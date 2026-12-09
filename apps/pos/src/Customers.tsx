import {
  PAYMENT_METHOD_LABELS,
  PAYMENT_REFERENCE_REQUIRED,
  SETTLEMENT_METHODS,
  type SettlementMethod,
} from '@pharvo/domain';
import { useEffect, useState } from 'react';
import { get, post } from './api';
import { Button, ErrorBox, errorMessage, inputClass, useAction } from './ui';

/** Fiche client telle que renvoyée par l'API (ADR-0012). */
export interface Customer {
  id: string;
  fullName: string;
  phone: string;
  creditLimitXof: number;
  balanceXof: number;
  availableXof: number;
  overdue: boolean;
}

const fmt = (n: number) => `${new Intl.NumberFormat('fr-FR').format(n)} F`;
const toInt = (v: string) => {
  const n = Number(v.replace(/\s/g, ''));
  return v.trim() === '' || !Number.isSafeInteger(n) || n < 0 ? null : n;
};

/** Résumé du compte : ce que le client doit et le crédit encore disponible. */
export function CustomerCard({
  customer,
  onChange,
}: {
  customer: Customer;
  onChange?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2 rounded-lg bg-slate-50 p-3 text-sm ring-1 ring-slate-200">
      <div className="min-w-0">
        <div className="break-words font-semibold">{customer.fullName}</div>
        <div className="text-slate-600">{customer.phone}</div>
        <div className="mt-1">
          Doit <strong>{fmt(customer.balanceXof)}</strong> · disponible{' '}
          <strong>{fmt(customer.availableXof)}</strong>
        </div>
        {customer.overdue && (
          <div className="font-medium text-red-700">Remboursement en retard</div>
        )}
      </div>
      {onChange && (
        <Button variant="ghost" className="px-2 py-1 text-sm" onClick={onChange}>
          Changer
        </Button>
      )}
    </div>
  );
}

/** Recherche d'un client par nom ou téléphone ; création rapide d'une fiche. */
export function CustomerPicker({
  onPick,
  canCreate = true,
}: {
  onPick: (c: Customer) => void;
  canCreate?: boolean;
}) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Customer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setResults([]);
      return;
    }
    const t = setTimeout(() => {
      get<Customer[]>(`/customers?q=${encodeURIComponent(term)}&limit=6`)
        .then((r) => {
          setResults(r);
          setError(null);
        })
        .catch((e: unknown) => setError(errorMessage(e)));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  if (creating) {
    return <NewCustomer initial={q} onCancel={() => setCreating(false)} onCreated={onPick} />;
  }
  return (
    <div className="space-y-2">
      <input
        aria-label="Chercher un client"
        autoComplete="off"
        className="w-full rounded-lg border border-slate-300 px-3 py-2"
        placeholder="Nom ou téléphone du client"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {results.length > 0 && (
        <ul className="divide-y divide-slate-100 rounded-lg ring-1 ring-slate-200">
          {results.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className="flex w-full flex-wrap justify-between gap-x-3 px-3 py-2 text-left text-sm hover:bg-slate-50"
                onClick={() => onPick(c)}
              >
                <span className="min-w-0 break-words font-medium">{c.fullName}</span>
                <span className="text-slate-500">
                  {c.phone} · doit {fmt(c.balanceXof)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {q.trim().length >= 2 && results.length === 0 && !error && (
        <p className="text-sm text-slate-500">Aucun client trouvé.</p>
      )}
      <ErrorBox error={error} />
      {canCreate && (
        <Button variant="secondary" className="w-full text-sm" onClick={() => setCreating(true)}>
          Nouveau client
        </Button>
      )}
    </div>
  );
}

function NewCustomer({
  initial,
  onCancel,
  onCreated,
}: {
  initial: string;
  onCancel: () => void;
  onCreated: (c: Customer) => void;
}) {
  const looksLikePhone = /^[\d\s+.-]+$/.test(initial.trim());
  const [fullName, setFullName] = useState(looksLikePhone ? '' : initial.trim());
  const [phone, setPhone] = useState(looksLikePhone ? initial.trim() : '');
  const { busy, error, run } = useAction();
  return (
    <div className="space-y-2 rounded-lg p-3 ring-1 ring-slate-200">
      <div className="text-sm font-medium">Nouveau client</div>
      <input
        aria-label="Nom et prénom du client"
        className="w-full rounded-lg border border-slate-300 px-3 py-2"
        placeholder="Nom et prénom"
        value={fullName}
        onChange={(e) => setFullName(e.target.value)}
      />
      <input
        aria-label="Téléphone du client"
        inputMode="tel"
        className="w-full rounded-lg border border-slate-300 px-3 py-2"
        placeholder="Téléphone"
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
      />
      <p className="text-xs text-slate-500">
        Le plafond de crédit est celui proposé par le titulaire ; il le modifie au back-office.
      </p>
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel} disabled={busy}>
          Annuler
        </Button>
        <Button
          disabled={busy || fullName.trim().length < 2 || phone.trim().length < 7}
          onClick={() =>
            void run(async () => onCreated(await post<Customer>('/customers', { fullName, phone })))
          }
        >
          Enregistrer le client
        </Button>
      </div>
    </div>
  );
}

/** Remboursement d'un crédit, encaissé dans la caisse ouverte de la personne. */
export function RepaymentDialog({
  onClose,
  onRepaid,
}: {
  onClose: () => void;
  onRepaid: () => void;
}) {
  // Même identifiant à chaque nouvel essai : le remboursement n'est jamais compté deux fois.
  const [clientRepaymentId, setId] = useState(() => crypto.randomUUID());
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [method, setMethod] = useState<SettlementMethod>('cash');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [done, setDone] = useState<Customer | null>(null);
  const { busy, error, run } = useAction();
  const amountXof = toInt(amount);
  const tooMuch = customer !== null && amountXof !== null && amountXof > customer.balanceXof;
  const needsRef = PAYMENT_REFERENCE_REQUIRED[method] && !reference.trim();

  const submit = () =>
    void run(async () => {
      const after = await post<Customer>(`/customers/${customer!.id}/repayments`, {
        clientRepaymentId,
        method,
        amountXof,
        reference: reference.trim() || null,
      });
      setDone(after);
      setId(crypto.randomUUID());
      onRepaid();
    });

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="repay-title"
      className="fixed inset-0 z-20 grid place-items-center overflow-y-auto bg-slate-900/50 p-3"
    >
      <div className="w-full max-w-md space-y-4 rounded-2xl bg-white p-5 shadow-xl sm:p-6">
        <h2 id="repay-title" className="text-lg font-semibold">
          Remboursement de crédit
        </h2>
        {done ? (
          <>
            <p className="rounded-lg bg-emerald-50 p-3 text-emerald-800 ring-1 ring-emerald-200">
              Remboursement enregistré. {done.fullName} doit encore{' '}
              <strong>{fmt(done.balanceXof)}</strong>.
            </p>
            <div className="flex justify-end">
              <Button autoFocus onClick={onClose}>
                Terminer
              </Button>
            </div>
          </>
        ) : (
          <>
            {customer ? (
              <CustomerCard customer={customer} onChange={() => setCustomer(null)} />
            ) : (
              <CustomerPicker onPick={setCustomer} canCreate={false} />
            )}
            {customer && customer.balanceXof === 0 && (
              <p className="text-sm text-slate-600">Ce client ne doit rien.</p>
            )}
            {customer && customer.balanceXof > 0 && (
              <>
                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium">Moyen de paiement</legend>
                  <div className="flex flex-wrap gap-2">
                    {SETTLEMENT_METHODS.map((m) => (
                      <label
                        key={m}
                        className={`cursor-pointer rounded-lg px-3 py-2 text-sm ring-1 ${
                          method === m ? 'bg-pharvo-50 ring-pharvo-600' : 'ring-slate-300'
                        }`}
                      >
                        <input
                          type="radio"
                          name="repay-method"
                          className="sr-only"
                          checked={method === m}
                          onChange={() => setMethod(m)}
                        />
                        {PAYMENT_METHOD_LABELS[m]}
                      </label>
                    ))}
                  </div>
                </fieldset>
                <label className="block text-sm font-medium">
                  Montant remboursé (F CFA)
                  <input
                    inputMode="numeric"
                    className={`${inputClass} mt-1`}
                    placeholder={String(customer.balanceXof)}
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                  />
                </label>
                <button
                  type="button"
                  className="text-sm font-medium text-pharvo-700 underline"
                  onClick={() => setAmount(String(customer.balanceXof))}
                >
                  Tout rembourser ({fmt(customer.balanceXof)})
                </button>
                {PAYMENT_REFERENCE_REQUIRED[method] && (
                  <label className="block text-sm font-medium">
                    Référence {PAYMENT_METHOD_LABELS[method]}
                    <input
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                      placeholder="Référence de la transaction (vérifiée sur le téléphone)"
                      value={reference}
                      onChange={(e) => setReference(e.target.value)}
                    />
                  </label>
                )}
                {tooMuch && (
                  <p className="text-sm text-amber-800">
                    Le client doit seulement {fmt(customer.balanceXof)}.
                  </p>
                )}
              </>
            )}
            <ErrorBox error={error} />
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={onClose} disabled={busy}>
                Annuler
              </Button>
              <Button
                disabled={
                  busy ||
                  !customer ||
                  !amountXof ||
                  tooMuch ||
                  needsRef ||
                  customer.balanceXof === 0
                }
                onClick={submit}
              >
                {busy ? 'Enregistrement…' : 'Encaisser le remboursement'}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
