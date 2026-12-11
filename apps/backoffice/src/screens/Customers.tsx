import { PAYMENT_METHOD_LABELS, type SettlementMethod } from '@pharvo/domain';
import { useState } from 'react';
import { get, post } from '../api';
import { useSession } from '../session';
import {
  Badge,
  Button,
  Card,
  ErrorBox,
  Field,
  formatDate,
  formatXof,
  inputClass,
  Modal,
  PageHeader,
  useAction,
  useResource,
} from '../ui';

interface Customer {
  id: string;
  fullName: string;
  phone: string;
  address: string | null;
  idNumber: string | null;
  creditLimitXof: number;
  balanceXof: number;
  availableXof: number;
  oldestUnpaidAt: string | null;
  overdue: boolean;
  createdAt: string;
}

interface Entry {
  id: string;
  kind: 'sale' | 'repayment' | 'reversal';
  at: string;
  amountXof: number;
  saleNo: number | null;
  method: SettlementMethod | null;
  reference: string | null;
  byName: string;
}

interface CreditSettings {
  defaultLimitXof: number;
  overdueDays: number;
}

type Filter = 'all' | 'debtors' | 'overdue';
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'Tous' },
  { id: 'debtors', label: 'Doivent de l’argent' },
  { id: 'overdue', label: 'En retard' },
];

const day = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat('fr-SN', { timeZone: 'Africa/Dakar', dateStyle: 'short' }).format(
        new Date(iso),
      )
    : '—';

const toInt = (v: string) => {
  const n = Number(v.replace(/\s/g, ''));
  return v.trim() === '' || !Number.isSafeInteger(n) || n < 0 ? null : n;
};

function statusBadge(c: Customer) {
  if (c.overdue) return <Badge tone="red">En retard</Badge>;
  if (c.balanceXof > 0) return <Badge tone="amber">Doit {formatXof(c.balanceXof)}</Badge>;
  return <Badge tone="green">À jour</Badge>;
}

/** Clients et crédit client (S6b-1, ADR-0012). */
export function CustomersScreen() {
  const { can } = useSession();
  const canView = can('customers', 'view');
  const canCreate = can('customers', 'create');
  const canConfigure = can('settings', 'configure');
  const [filter, setFilter] = useState<Filter>('debtors');
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const list = useResource(
    () =>
      canView
        ? get<Customer[]>(
            `/customers?filter=${filter}&limit=200${q.trim().length >= 2 ? `&q=${encodeURIComponent(q.trim())}` : ''}`,
          )
        : Promise.resolve([]),
    [canView, filter, q],
  );
  const debtors = useResource(
    () => (canView ? get<Customer[]>('/customers?filter=debtors&limit=200') : Promise.resolve([])),
    [canView],
  );
  const reload = () => {
    list.reload();
    debtors.reload();
  };
  const totalDue = (debtors.data ?? []).reduce((s, c) => s + c.balanceXof, 0);
  const late = (debtors.data ?? []).filter((c) => c.overdue);

  return (
    <>
      <PageHeader
        title="Clients et crédit"
        subtitle="Ventes à crédit des clients habitués : chacun a un plafond, au-delà un pharmacien valide. Le client rembourse à n’importe quelle caisse ouverte."
        actions={
          <>
            {canCreate && <Button onClick={() => setAdding(true)}>Ajouter un client</Button>}
            <Button variant="secondary" onClick={reload}>
              Actualiser
            </Button>
          </>
        }
      />

      {canView && (
        <>
          <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Card className="p-4">
              <div className="text-sm text-slate-500">Total dû par les clients</div>
              <div className="mt-1 text-2xl font-bold" aria-label="Total dû par les clients">
                {formatXof(totalDue)}
              </div>
            </Card>
            <Card className="p-4">
              <div className="text-sm text-slate-500">Clients qui doivent</div>
              <div className="mt-1 text-2xl font-bold">{debtors.data?.length ?? '—'}</div>
            </Card>
            <Card className="p-4">
              <div className="text-sm text-slate-500">Dont en retard</div>
              <div className={`mt-1 text-2xl font-bold ${late.length ? 'text-red-700' : ''}`}>
                {debtors.data ? late.length : '—'}
              </div>
            </Card>
          </div>

          <section className="mb-8">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <div className="flex flex-wrap gap-1" role="tablist" aria-label="Filtre des clients">
                {FILTERS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    role="tab"
                    aria-selected={filter === f.id}
                    onClick={() => setFilter(f.id)}
                    className={`rounded-full px-3 py-1.5 text-sm ring-1 ${
                      filter === f.id
                        ? 'bg-pharvo-600 text-white ring-pharvo-600'
                        : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              <input
                aria-label="Chercher un client"
                className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm sm:max-w-xs"
                placeholder="Nom ou téléphone"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
            <ErrorBox error={list.error} />
            {list.data?.length === 0 && (
              <Card className="p-6 text-center text-sm text-slate-500">
                {filter === 'overdue'
                  ? 'Aucun client en retard.'
                  : filter === 'debtors'
                    ? 'Aucun client ne doit d’argent.'
                    : 'Aucun client enregistré.'}
              </Card>
            )}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {list.data?.map((c) => (
                <Card key={c.id} className="space-y-2 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
                    <div className="min-w-0">
                      <div className="font-semibold break-words">{c.fullName}</div>
                      <div className="text-sm text-slate-500">{c.phone}</div>
                    </div>
                    <span className="shrink-0">{statusBadge(c)}</span>
                  </div>
                  <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-sm">
                    <dt className="text-slate-500">Doit</dt>
                    <dd className="text-right font-medium">{formatXof(c.balanceXof)}</dd>
                    <dt className="text-slate-500">Plafond</dt>
                    <dd className="text-right">{formatXof(c.creditLimitXof)}</dd>
                    {c.oldestUnpaidAt && (
                      <>
                        <dt className="text-slate-500">Dette la plus ancienne</dt>
                        <dd className="text-right">{day(c.oldestUnpaidAt)}</dd>
                      </>
                    )}
                  </dl>
                  <Button
                    variant="ghost"
                    className="-ml-2 px-2 py-1"
                    onClick={() => setOpenId(c.id)}
                  >
                    Voir le compte
                  </Button>
                </Card>
              ))}
            </div>
          </section>
        </>
      )}

      {canConfigure && <CreditSettingsSection />}

      {adding && (
        <CustomerForm
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            setFilter('all');
            reload();
          }}
        />
      )}
      {openId && (
        <CustomerAccount
          id={openId}
          onClose={() => setOpenId(null)}
          onChanged={reload}
          canEdit={canCreate}
          canSetLimit={can('customers', 'configure')}
        />
      )}
    </>
  );
}

function CustomerForm({
  customer,
  onClose,
  onDone,
}: {
  customer?: Customer;
  onClose: () => void;
  onDone: () => void;
}) {
  const [fullName, setFullName] = useState(customer?.fullName ?? '');
  const [phone, setPhone] = useState(customer?.phone ?? '');
  const [address, setAddress] = useState(customer?.address ?? '');
  const [idNumber, setIdNumber] = useState(customer?.idNumber ?? '');
  const { busy, error, run } = useAction();
  return (
    <Modal title={customer ? 'Modifier la fiche' : 'Ajouter un client'} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await post(customer ? `/customers/${customer.id}` : '/customers', {
              fullName,
              phone,
              address: address.trim() || null,
              idNumber: idNumber.trim() || null,
            });
            onDone();
          });
        }}
      >
        <Field label="Nom et prénom">
          <input
            className={inputClass}
            maxLength={80}
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
          />
        </Field>
        <Field label="Téléphone">
          <input
            className={inputClass}
            inputMode="tel"
            maxLength={20}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        </Field>
        <Field label="Adresse (facultatif)">
          <input
            className={inputClass}
            maxLength={120}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
        </Field>
        <Field label="N° de pièce d’identité (facultatif)">
          <input
            className={inputClass}
            maxLength={40}
            value={idNumber}
            onChange={(e) => setIdNumber(e.target.value)}
          />
        </Field>
        {!customer && (
          <p className="text-sm text-slate-600">
            Le plafond de crédit sera celui proposé dans les réglages ; vous pourrez le changer
            ensuite.
          </p>
        )}
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button
            type="submit"
            disabled={busy || fullName.trim().length < 2 || phone.trim().length < 7}
          >
            Enregistrer
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function CustomerAccount({
  id,
  onClose,
  onChanged,
  canEdit,
  canSetLimit,
}: {
  id: string;
  onClose: () => void;
  onChanged: () => void;
  canEdit: boolean;
  canSetLimit: boolean;
}) {
  const account = useResource(() => get<Customer & { entries: Entry[] }>(`/customers/${id}`), [id]);
  const [editing, setEditing] = useState(false);
  const [limiting, setLimiting] = useState(false);
  const c = account.data;
  const changed = () => {
    account.reload();
    onChanged();
  };

  if (editing && c) {
    return (
      <CustomerForm
        customer={c}
        onClose={() => setEditing(false)}
        onDone={() => {
          setEditing(false);
          changed();
        }}
      />
    );
  }
  if (limiting && c) {
    return (
      <LimitForm
        customer={c}
        onClose={() => setLimiting(false)}
        onDone={() => {
          setLimiting(false);
          changed();
        }}
      />
    );
  }
  return (
    <Modal title={c ? c.fullName : 'Compte client'} onClose={onClose} wide>
      <ErrorBox error={account.error} />
      {c && (
        <>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 text-sm text-slate-600">
              <div>{c.phone}</div>
              {c.address && <div className="break-words">{c.address}</div>}
              {c.idNumber && <div>Pièce : {c.idNumber}</div>}
            </div>
            <span className="shrink-0">{statusBadge(c)}</span>
          </div>
          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-slate-500">Doit</dt>
              <dd className="text-xl font-bold">{formatXof(c.balanceXof)}</dd>
            </div>
            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-slate-500">Plafond</dt>
              <dd className="text-xl font-bold">{formatXof(c.creditLimitXof)}</dd>
            </div>
            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-slate-500">Encore disponible</dt>
              <dd className="text-xl font-bold">{formatXof(c.availableXof)}</dd>
            </div>
          </dl>
          {c.overdue && (
            <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800 ring-1 ring-red-200">
              Dette non remboursée depuis le {day(c.oldestUnpaidAt)}.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {canEdit && (
              <Button variant="secondary" onClick={() => setEditing(true)}>
                Modifier la fiche
              </Button>
            )}
            {canSetLimit && (
              <Button variant="secondary" onClick={() => setLimiting(true)}>
                Changer le plafond
              </Button>
            )}
          </div>
          <h3 className="font-semibold">Relevé</h3>
          {c.entries.length === 0 ? (
            <p className="text-sm text-slate-500">Aucune vente à crédit pour l’instant.</p>
          ) : (
            <ul className="divide-y divide-slate-100 rounded-lg ring-1 ring-slate-200">
              {c.entries.map((e) => (
                <li
                  key={e.id}
                  className="flex flex-wrap justify-between gap-x-3 gap-y-1 p-3 text-sm"
                >
                  <div className="min-w-0">
                    <div className="font-medium">
                      {e.kind === 'sale'
                        ? `Vente n° ${e.saleNo} à crédit`
                        : e.kind === 'reversal'
                          ? `Annulation / retour du ticket n° ${e.saleNo}`
                          : `Remboursement ${PAYMENT_METHOD_LABELS[e.method!]}${
                              e.reference ? ` (${e.reference})` : ''
                            }`}
                    </div>
                    <div className="text-slate-500">
                      {formatDate(e.at)} · {e.byName}
                    </div>
                  </div>
                  <div
                    className={`shrink-0 font-semibold ${e.kind === 'sale' ? 'text-amber-800' : 'text-emerald-700'}`}
                  >
                    {e.kind === 'sale' ? '+' : '−'} {formatXof(e.amountXof)}
                  </div>
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-slate-500">
            Les remboursements s’encaissent au poste de caisse (bouton « Remboursement de crédit »),
            dans la caisse ouverte de la personne.
          </p>
        </>
      )}
    </Modal>
  );
}

function LimitForm({
  customer,
  onClose,
  onDone,
}: {
  customer: Customer;
  onClose: () => void;
  onDone: () => void;
}) {
  const [limit, setLimit] = useState(String(customer.creditLimitXof));
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  const value = toInt(limit);
  return (
    <Modal title={`Plafond de ${customer.fullName}`} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await post(`/customers/${customer.id}/credit-limit`, {
              creditLimitXof: value,
              reason: reason.trim(),
            });
            onDone();
          });
        }}
      >
        <Field
          label="Plafond de crédit (F CFA)"
          hint="0 : pas de crédit sans la validation d’un pharmacien."
        >
          <input
            className={inputClass}
            inputMode="numeric"
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
          />
        </Field>
        <Field label="Motif (obligatoire)" hint="Conservé dans le journal avec votre nom.">
          <textarea
            className={inputClass}
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" disabled={busy || value === null || reason.trim().length < 3}>
            Enregistrer
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function CreditSettingsSection() {
  const current = useResource(() => get<CreditSettings>('/customers/settings'));
  const [limit, setLimit] = useState<string | null>(null);
  const [days, setDays] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  const shownLimit = limit ?? (current.data ? String(current.data.defaultLimitXof) : '');
  const shownDays = days ?? (current.data ? String(current.data.overdueDays) : '');
  return (
    <section className="mb-8">
      <h2 className="mb-3 font-semibold">Réglages du crédit</h2>
      <Card className="max-w-lg space-y-3 p-4">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            setSaved(false);
            void run(async () => {
              await post('/customers/settings', {
                defaultLimitXof: toInt(shownLimit),
                overdueDays: toInt(shownDays),
              });
              setSaved(true);
              setLimit(null);
              setDays(null);
              current.reload();
            });
          }}
        >
          <Field
            label="Plafond proposé pour un nouveau client (F CFA)"
            hint="0 : aucun crédit sans validation d’un pharmacien, tant que vous n’avez pas fixé de plafond."
          >
            <input
              className={inputClass}
              inputMode="numeric"
              value={shownLimit}
              onChange={(e) => {
                setLimit(e.target.value);
                setSaved(false);
              }}
            />
          </Field>
          <Field
            label="Retard après (jours, de 1 à 365)"
            hint="Une dette non remboursée depuis plus longtemps est signalée « en retard »."
          >
            <input
              className={`${inputClass} w-28`}
              inputMode="numeric"
              value={shownDays}
              onChange={(e) => {
                setDays(e.target.value);
                setSaved(false);
              }}
            />
          </Field>
          <Button type="submit" disabled={busy || !shownLimit || !shownDays}>
            Enregistrer
          </Button>
        </form>
        <ErrorBox error={error ?? current.error} />
        {saved && <p className="text-sm text-emerald-700">Réglages enregistrés.</p>}
      </Card>
    </section>
  );
}
