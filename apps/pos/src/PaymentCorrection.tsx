import {
  correctionLowersCash,
  OTHER_REASON,
  PAYMENT_METHOD_LABELS,
  PAYMENT_REFERENCE_REQUIRED,
  SETTLEMENT_METHODS,
  type SettlementMethod,
} from '@pharvo/domain';
import { useState } from 'react';
import { ApiError, get, post } from './api';
import { fmtXof } from './Cash';
import { Button, ErrorBox, errorMessage, inputClass } from './ui';

interface Correctable {
  saleId: string;
  saleNo: number;
  createdAt: string;
  totalXof: number;
  payments: Partial<Record<SettlementMethod, number>>;
  creditXof: number;
  blocked: string | null;
  reasons: string[];
}

interface Correction {
  fromMethod: SettlementMethod;
  toMethod: SettlementMethod;
  amountXof: number;
  approvedByName: string | null;
}

const label = (m: SettlementMethod) => PAYMENT_METHOD_LABELS[m];

/** Ce que la personne au comptoir doit faire après la correction. */
function afterText(c: Correction): string {
  if (c.fromMethod === 'cash') return `Les espèces attendues baissent de ${fmtXof(c.amountXof)}.`;
  if (c.toMethod === 'cash') {
    return `Les espèces attendues augmentent de ${fmtXof(c.amountXof)} : l’argent doit être dans le tiroir.`;
  }
  return 'Les espèces attendues ne changent pas.';
}

/**
 * Correction du moyen de paiement d'un ticket de la caisse ouverte (ADR-0021). Quand les espèces
 * baissent, une autre personne habilitée valide ici même.
 */
export function PaymentCorrectionDialog({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: () => void;
}) {
  // Même identifiant à chaque nouvel essai : la correction n'est jamais enregistrée deux fois.
  const [clientCorrectionId] = useState(() => crypto.randomUUID());
  const [ticketNo, setTicketNo] = useState('');
  const [sale, setSale] = useState<Correctable | null>(null);
  const [from, setFrom] = useState<SettlementMethod>('cash');
  const [to, setTo] = useState<SettlementMethod>('wave');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const [needsApproval, setNeedsApproval] = useState(false);
  const [login, setLogin] = useState('');
  const [secret, setSecret] = useState('');
  const [done, setDone] = useState<Correction | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'payment_correction_approval_required') {
        setNeedsApproval(true);
      } else {
        setError(errorMessage(e));
      }
    } finally {
      setBusy(false);
    }
  };

  const find = () =>
    void act(async () => {
      const no = Number(ticketNo.trim());
      if (!Number.isSafeInteger(no) || no < 1) throw new Error('Numéro de ticket invalide');
      const [found] = await get<{ id: string }[]>(`/sales?no=${no}`);
      if (!found) throw new Error(`Ticket n° ${no} introuvable`);
      const s = await get<Correctable>(`/payment-corrections/sales/${found.id}`);
      const first = SETTLEMENT_METHODS.find((m) => (s.payments[m] ?? 0) > 0) ?? 'cash';
      setSale(s);
      setFrom(first);
      setTo(SETTLEMENT_METHODS.find((m) => m !== first)!);
      setAmount(String(s.payments[first] ?? ''));
      setReason(s.reasons[0] ?? '');
    });

  const paid = sale ? SETTLEMENT_METHODS.filter((m) => (sale.payments[m] ?? 0) > 0) : [];
  const value = Number(amount);
  const available = sale?.payments[from] ?? 0;
  const validAmount = amount !== '' && Number.isSafeInteger(value) && value > 0;
  const tooMuch = validAmount && value > available;
  const needsReference = PAYMENT_REFERENCE_REQUIRED[to] && !reference.trim();
  const needsComment = reason === OTHER_REASON && !comment.trim();
  const lowersCash = correctionLowersCash(from, to);
  const locked = needsApproval;

  const submit = () =>
    void act(async () => {
      const c = await post<Correction>(`/payment-corrections/sales/${sale!.saleId}`, {
        clientCorrectionId,
        fromMethod: from,
        toMethod: to,
        amountXof: value,
        ...(reference.trim() ? { reference: reference.trim() } : {}),
        reason,
        ...(comment.trim() ? { comment: comment.trim() } : {}),
        approver: needsApproval ? { login, secret } : null,
      });
      setDone(c);
      onDone();
    });

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="correction-title"
      className="fixed inset-0 z-20 grid place-items-center overflow-y-auto bg-slate-900/50 p-3"
    >
      <form
        className="w-full max-w-md space-y-4 rounded-2xl bg-white p-5 shadow-xl sm:p-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (sale) submit();
          else if (ticketNo) find();
        }}
      >
        <h2 id="correction-title" className="text-lg font-semibold">
          Corriger un moyen de paiement
        </h2>
        {done ? (
          <>
            <div className="space-y-1 rounded-lg bg-emerald-50 p-3 text-emerald-900 ring-1 ring-emerald-200">
              <p className="font-semibold">
                {fmtXof(done.amountXof)} passés de {label(done.fromMethod)} à {label(done.toMethod)}
                .
              </p>
              <p className="text-sm">
                {afterText(done)}
                {done.approvedByName ? ` Validé par ${done.approvedByName}.` : ''}
              </p>
            </div>
            <div className="flex justify-end">
              <Button autoFocus onClick={onClose}>
                Terminer
              </Button>
            </div>
          </>
        ) : !sale ? (
          <>
            <label className="block text-sm font-medium">
              Numéro du ticket
              <input
                autoFocus
                inputMode="numeric"
                className={`${inputClass} mt-1`}
                value={ticketNo}
                onChange={(e) => setTicketNo(e.target.value.replace(/\D/g, ''))}
              />
            </label>
            <ErrorBox error={error} />
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={onClose} disabled={busy}>
                Fermer
              </Button>
              <Button type="submit" disabled={busy || !ticketNo}>
                {busy ? 'Recherche…' : 'Retrouver le ticket'}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-sm text-slate-600">
              Ticket n° {sale.saleNo} · {fmtXof(sale.totalXof)} ·{' '}
              {paid.map((m) => `${label(m)} ${fmtXof(sale.payments[m]!)}`).join(', ')}
              {sale.creditXof ? ` · crédit ${fmtXof(sale.creditXof)} (non corrigeable ici)` : ''}
            </p>
            {sale.blocked ? (
              <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800 ring-1 ring-red-200">
                {sale.blocked}
              </p>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <label className="block text-sm font-medium">
                    Moyen enregistré
                    <select
                      className={`${inputClass} mt-1`}
                      disabled={locked}
                      value={from}
                      onChange={(e) => {
                        const m = e.target.value as SettlementMethod;
                        setFrom(m);
                        setAmount(String(sale.payments[m] ?? ''));
                        if (m === to) setTo(SETTLEMENT_METHODS.find((x) => x !== m)!);
                      }}
                    >
                      {paid.map((m) => (
                        <option key={m} value={m}>
                          {label(m)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-sm font-medium">
                    Moyen réel
                    <select
                      className={`${inputClass} mt-1`}
                      disabled={locked}
                      value={to}
                      onChange={(e) => setTo(e.target.value as SettlementMethod)}
                    >
                      {SETTLEMENT_METHODS.filter((m) => m !== from).map((m) => (
                        <option key={m} value={m}>
                          {label(m)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <label className="block text-sm font-medium">
                  Montant à déplacer (F CFA)
                  <input
                    inputMode="numeric"
                    className={`${inputClass} mt-1`}
                    disabled={locked}
                    value={amount}
                    onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))}
                  />
                </label>
                {tooMuch && (
                  <p className="text-sm text-red-700">
                    Le ticket ne compte que {fmtXof(available)} en {label(from)}.
                  </p>
                )}
                {PAYMENT_REFERENCE_REQUIRED[to] && (
                  <label className="block text-sm font-medium">
                    Référence de la transaction {label(to)}
                    <input
                      className={`${inputClass} mt-1`}
                      maxLength={60}
                      disabled={locked}
                      value={reference}
                      onChange={(e) => setReference(e.target.value)}
                    />
                  </label>
                )}
                <label className="block text-sm font-medium">
                  Motif
                  <select
                    className={`${inputClass} mt-1`}
                    disabled={locked}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  >
                    {sale.reasons.map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </select>
                </label>
                <label className="block text-sm font-medium">
                  Commentaire {reason === OTHER_REASON ? '(obligatoire)' : '(facultatif)'}
                  <input
                    className={`${inputClass} mt-1`}
                    maxLength={280}
                    disabled={locked}
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                  />
                </label>
                {lowersCash && !needsApproval && (
                  <p className="text-sm text-amber-800">
                    Les espèces attendues vont baisser : une autre personne habilitée devra valider.
                  </p>
                )}
                {needsApproval && (
                  <div className="space-y-3 rounded-lg bg-amber-50 p-3 ring-1 ring-amber-200">
                    <p className="text-sm text-amber-900">
                      Une autre personne habilitée valide la correction en saisissant ses
                      identifiants.
                    </p>
                    <label className="block text-sm font-medium">
                      Identifiant de la personne qui valide
                      <input
                        autoFocus
                        autoComplete="off"
                        className={`${inputClass} mt-1`}
                        value={login}
                        onChange={(e) => setLogin(e.target.value)}
                      />
                    </label>
                    <label className="block text-sm font-medium">
                      Son PIN ou mot de passe
                      <input
                        type="password"
                        autoComplete="off"
                        className={`${inputClass} mt-1`}
                        value={secret}
                        onChange={(e) => setSecret(e.target.value)}
                      />
                    </label>
                  </div>
                )}
              </>
            )}
            <ErrorBox error={error} />
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={onClose} disabled={busy}>
                Annuler
              </Button>
              {!sale.blocked && (
                <Button
                  type="submit"
                  disabled={
                    busy ||
                    !validAmount ||
                    tooMuch ||
                    !reason ||
                    needsReference ||
                    needsComment ||
                    (needsApproval && (!login || !secret))
                  }
                >
                  {busy ? 'Enregistrement…' : needsApproval ? 'Valider' : 'Corriger'}
                </Button>
              )}
            </div>
          </>
        )}
      </form>
    </div>
  );
}
