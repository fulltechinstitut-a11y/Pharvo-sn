import {
  dakarToday,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  type PaymentMethod,
  type SalesRegisterDay,
  type SalesRegisterDayTotal,
  type SalesRegisterEntry,
} from '@pharvo/domain';
import { useState, type FormEvent } from 'react';
import { get, post } from '../api';
import { useSession } from '../session';
import {
  Badge,
  Button,
  Card,
  ErrorBox,
  Field,
  formatDate,
  formatDay,
  formatXof,
  inputClass,
  PageHeader,
  ReasonModal,
  Table,
  useAction,
  useResource,
} from '../ui';
import { AmountField, toInt } from './cashForm';
import { signedXof } from './Handovers';

/**
 * Registre des ventes (ADR-0035) : le cahier papier, à l'écran. Il se remplit en parallèle de la
 * caisse et donne le total du jour, à comparer aux ventes de PHARVO.
 */
export function SalesRegisterScreen() {
  const { me, can } = useSession();
  const today = dakarToday();
  const [day, setDay] = useState(today);
  const [cancelling, setCancelling] = useState<SalesRegisterEntry | null>(null);
  const register = useResource(() => get<SalesRegisterDay>(`/sales-register?day=${day}`), [day]);
  const days = useResource(() => get<SalesRegisterDayTotal[]>('/sales-register/days'));
  const reload = () => {
    register.reload();
    days.reload();
  };
  // Pendant le chargement d'un autre jour, ne pas montrer les lignes du jour précédent.
  const r = register.data?.day === day ? register.data : null;
  const gap = r ? r.totals.totalXof - r.sales.netXof : 0;
  const cancelButton = (e: SalesRegisterEntry) =>
    !e.cancelledAt &&
    (r?.canCancelAll || e.createdById === me.id) && (
      <Button variant="ghost" className="print:hidden" onClick={() => setCancelling(e)}>
        Annuler
      </Button>
    );

  return (
    <>
      <PageHeader
        title="Registre des ventes"
        subtitle="Votre cahier de ventes : inscrivez chaque vente et le client. Il sert à vérifier la journée ; il ne change ni la caisse ni le stock."
        actions={
          <div className="flex flex-wrap gap-2 print:hidden">
            <input
              type="date"
              aria-label="Jour"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
              value={day}
              max={today}
              onChange={(e) => e.target.value && setDay(e.target.value)}
            />
            <Button variant="secondary" onClick={() => window.print()}>
              Imprimer
            </Button>
          </div>
        }
      />
      <ErrorBox error={register.error} />
      {r && (
        <p className="mb-3 hidden text-sm print:block">
          {r.pharmacyName} · journée du {formatDay(r.day)}
          {r.everyone ? '' : ` · ${me.fullName}`}
        </p>
      )}
      {r && (
        <div className="mb-6 grid gap-3 sm:grid-cols-3">
          <Card className="p-4">
            <div className="text-sm text-slate-500">Total du registre</div>
            <div className="mt-1 text-2xl font-bold" aria-label="Total du registre">
              {formatXof(r.totals.totalXof)}
            </div>
            <div className="text-sm text-slate-500">
              {r.totals.count} vente(s) inscrite(s) le {formatDay(r.day)}
            </div>
          </Card>
          <Card className="p-4">
            <div className="text-sm text-slate-500">
              {r.everyone ? 'Ventes dans PHARVO' : 'Mes ventes dans PHARVO'}
            </div>
            <div className="mt-1 text-2xl font-bold">{formatXof(r.sales.netXof)}</div>
            <div className="text-sm text-slate-500">
              {r.sales.count} ticket(s), annulations déduites
            </div>
          </Card>
          <Card className="p-4">
            <div className="text-sm text-slate-500">Différence</div>
            <div
              className={`mt-1 text-2xl font-bold ${gap ? 'text-red-700' : 'text-emerald-700'}`}
              aria-label="Différence"
            >
              {gap ? signedXof(gap) : 'Aucune'}
            </div>
            <div className="text-sm text-slate-500">
              {gap > 0
                ? 'Le registre dépasse les ventes de PHARVO'
                : gap < 0
                  ? 'Des ventes manquent au registre'
                  : 'Le registre et PHARVO sont d’accord'}
            </div>
          </Card>
        </div>
      )}

      {can('cash_session', 'create') && <EntryForm day={day} onSaved={reload} />}

      <section className="mb-8">
        <h2 className="mb-3 font-semibold">Ventes inscrites le {formatDay(day)}</h2>
        <div className="space-y-2 md:hidden print:hidden">
          {r?.entries.length === 0 && (
            <Card className="p-6 text-center text-sm text-slate-500">
              Aucune vente inscrite ce jour.
            </Card>
          )}
          {r?.entries.map((e) => (
            <Card key={e.id} className={`p-3 text-sm ${e.cancelledAt ? 'opacity-60' : ''}`}>
              <div className="flex items-start justify-between gap-2">
                <Customer e={e} />
                <Amount e={e} />
              </div>
              <div className="mt-1 break-words">{e.items}</div>
              <Details e={e} />
              <div className="text-right">{cancelButton(e)}</div>
            </Card>
          ))}
        </div>
        <Card className="hidden md:block print:block">
          <Table
            head={['Client', 'Produits', 'Paiement', 'Montant', '']}
            empty={r ? 'Aucune vente inscrite ce jour.' : 'Chargement…'}
          >
            {(r?.entries ?? []).map((e) => (
              <tr key={e.id} className={e.cancelledAt ? 'opacity-60' : ''}>
                <td className="px-4 py-3">
                  <Customer e={e} />
                </td>
                <td className="px-4 py-3">
                  <div className="break-words">{e.items}</div>
                  <Details e={e} />
                </td>
                <td className="px-4 py-3">{PAYMENT_METHOD_LABELS[e.paymentMethod]}</td>
                <td className="px-4 py-3 text-right whitespace-nowrap">
                  <Amount e={e} />
                </td>
                <td className="px-4 py-3 text-right">{cancelButton(e)}</td>
              </tr>
            ))}
          </Table>
        </Card>
        {r && r.totals.count > 0 && (
          <p className="mt-3 text-sm text-slate-600">
            {PAYMENT_METHODS.filter((m) => r.totals.byMethod[m])
              .map((m) => `${PAYMENT_METHOD_LABELS[m]} : ${formatXof(r.totals.byMethod[m])}`)
              .join(' · ')}
          </p>
        )}
      </section>

      <section className="print:hidden">
        <h2 className="mb-3 font-semibold">Total de chaque jour</h2>
        <ErrorBox error={days.error} />
        <Card className="max-w-lg divide-y divide-slate-100">
          {days.data?.length === 0 && (
            <p className="p-6 text-center text-sm text-slate-500">Le registre est vide.</p>
          )}
          {days.data?.map((d) => (
            <button
              key={d.day}
              type="button"
              onClick={() => setDay(d.day)}
              className="flex w-full items-center justify-between gap-3 p-3 text-left text-sm hover:bg-slate-50"
            >
              <span>
                <span className="font-medium">{formatDay(d.day)}</span>{' '}
                <span className="text-slate-500">· {d.count} vente(s)</span>
              </span>
              <span className="font-semibold">{formatXof(d.totalXof)}</span>
            </button>
          ))}
        </Card>
      </section>

      {cancelling && (
        <ReasonModal
          title="Annuler cette ligne"
          description="La ligne reste visible, barrée, avec votre motif. Elle ne compte plus dans le total."
          confirmLabel="Annuler la ligne"
          danger
          onClose={() => setCancelling(null)}
          onConfirm={async (reason) => {
            await post(`/sales-register/${cancelling.id}/cancel`, { reason });
            setCancelling(null);
            reload();
          }}
        />
      )}
    </>
  );
}

function Customer({ e }: { e: SalesRegisterEntry }) {
  return (
    <div className="min-w-0">
      <div className="font-medium break-words">{e.customerName ?? 'Client de passage'}</div>
      {e.customerPhone && <div className="text-xs text-slate-500">{e.customerPhone}</div>}
    </div>
  );
}

function Amount({ e }: { e: SalesRegisterEntry }) {
  return (
    <span className={`shrink-0 font-semibold ${e.cancelledAt ? 'line-through' : ''}`}>
      {formatXof(e.amountXof)}
    </span>
  );
}

function Details({ e }: { e: SalesRegisterEntry }) {
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
      <span>
        <span className="md:hidden print:hidden">{PAYMENT_METHOD_LABELS[e.paymentMethod]} · </span>
        {e.createdByName}, {formatDate(e.createdAt)}
      </span>
      {e.ticketCheck === 'match' && <Badge tone="green">Ticket {e.saleNo} vérifié</Badge>}
      {e.ticketCheck === 'different' && <Badge tone="red">Ticket {e.saleNo} : autre montant</Badge>}
      {e.ticketCheck === 'missing' && <Badge tone="amber">Ticket {e.saleNo} introuvable</Badge>}
      {e.cancelledAt && (
        <span className="text-red-700">
          Annulée par {e.cancelledByName} : « {e.cancelReason} »
        </span>
      )}
    </div>
  );
}

const EMPTY = { name: '', phone: '', items: '', amount: '', ticket: '' };

/** Reste ouvert après chaque ligne : on inscrit les ventes à la suite. */
function EntryForm({ day, onSaved }: { day: string; onSaved: () => void }) {
  const [clientEntryId, setId] = useState(() => crypto.randomUUID());
  const [v, setV] = useState(EMPTY);
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [saved, setSaved] = useState(false);
  const { busy, error, setError, run } = useAction();
  const set = (patch: Partial<typeof EMPTY>) => {
    setSaved(false);
    setV({ ...v, ...patch });
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const amountXof = toInt(v.amount);
    const saleNo = v.ticket.trim() === '' ? null : toInt(v.ticket);
    if (v.items.trim().length < 2) return setError('Indiquez les produits vendus');
    if (!amountXof) return setError('Indiquez le montant');
    if (saleNo === 0 || (saleNo === null && v.ticket.trim() !== '')) {
      return setError('Numéro de ticket invalide');
    }
    void run(async () => {
      await post('/sales-register', {
        clientEntryId,
        day,
        customerName: v.name,
        customerPhone: v.phone,
        items: v.items,
        amountXof,
        paymentMethod: method,
        saleNo,
      });
      setId(crypto.randomUUID());
      setV(EMPTY);
      setMethod('cash');
      setSaved(true);
      onSaved();
    });
  };

  return (
    <Card className="mb-8 p-4 print:hidden">
      <h2 className="mb-3 font-semibold">Inscrire une vente</h2>
      <form className="space-y-4" onSubmit={submit}>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Nom du client (facultatif)">
            <input
              className={inputClass}
              autoComplete="off"
              maxLength={120}
              value={v.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          </Field>
          <Field label="Téléphone (facultatif)">
            <input
              className={inputClass}
              type="tel"
              autoComplete="off"
              maxLength={20}
              value={v.phone}
              onChange={(e) => set({ phone: e.target.value })}
            />
          </Field>
          <Field label="Produits vendus">
            <input
              className={inputClass}
              maxLength={500}
              value={v.items}
              onChange={(e) => set({ items: e.target.value })}
            />
          </Field>
          <AmountField
            label="Montant (F CFA)"
            value={v.amount}
            onChange={(amount) => set({ amount })}
          />
          <Field label="Paiement">
            <select
              className={inputClass}
              value={method}
              onChange={(e) => setMethod(e.target.value as PaymentMethod)}
            >
              {PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>
                  {PAYMENT_METHOD_LABELS[m]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="N° de ticket (facultatif)">
            <input
              className={inputClass}
              inputMode="numeric"
              value={v.ticket}
              onChange={(e) => set({ ticket: e.target.value })}
            />
          </Field>
        </div>
        <ErrorBox error={error} />
        <div className="flex flex-wrap items-center justify-end gap-3">
          {saved && (
            <span role="status" className="text-sm text-emerald-700">
              Vente inscrite.
            </span>
          )}
          <Button type="submit" disabled={busy}>
            Inscrire
          </Button>
        </div>
      </form>
    </Card>
  );
}
