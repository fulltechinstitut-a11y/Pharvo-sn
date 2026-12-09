import {
  CASH_DENOMINATIONS,
  countTotal,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  type CashCount,
  type PaymentMethod,
} from '@pharvo/domain';
import { useEffect, useState, type FormEvent } from 'react';
import { get, post } from './api';
import { Button, ErrorBox, errorMessage, inputClass, useAction } from './ui';

/** Session de caisse telle que renvoyée par l'API (ADR-0011). */
export interface CashSession {
  id: string;
  drawerId: string;
  drawerName: string;
  status: 'open' | 'closed';
  openedAt: string;
  openingFloatXof: number;
  closingCountedXof: number | null;
  closingExpectedXof: number | null;
  closingGapXof: number | null;
  totals: {
    saleCount: number;
    salesTotalXof: number;
    byMethod: Record<PaymentMethod, number>;
    /** Remboursements de crédit client encaissés dans la session. */
    repayments?: { count: number; totalXof: number; byMethod: Record<string, number> };
    expectedCashXof: number;
  };
}

interface Drawer {
  id: string;
  name: string;
  status: 'available' | 'maintenance' | 'blocked';
  openSession: { userName: string } | null;
}

export const fmtXof = (n: number) => `${new Intl.NumberFormat('fr-FR').format(n)} F`;
const time = (iso: string) =>
  new Intl.DateTimeFormat('fr-SN', { timeZone: 'Africa/Dakar', timeStyle: 'short' }).format(
    new Date(iso),
  );
const toInt = (v: string) => {
  const n = Number(v.replace(/\s/g, ''));
  return v.trim() === '' || !Number.isSafeInteger(n) || n < 0 ? null : n;
};

/**
 * Saisie d'un montant d'espèces : le total, ou (au choix) le détail par billet et pièce, dont
 * le total est alors calculé.
 */
function CashAmount({
  label,
  total,
  count,
  onChange,
}: {
  label: string;
  total: string;
  count: CashCount | null;
  onChange: (total: string, count: CashCount | null) => void;
}) {
  const detailed = count !== null;
  return (
    <div className="space-y-3">
      <label className="block">
        <span className="mb-1 block text-sm font-medium text-slate-700">{label}</span>
        <input
          className={inputClass}
          inputMode="numeric"
          value={detailed ? String(countTotal(count)) : total}
          readOnly={detailed}
          onChange={(e) => onChange(e.target.value, null)}
          placeholder="0"
        />
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={detailed}
          onChange={(e) =>
            onChange(detailed ? String(countTotal(count)) : total, e.target.checked ? {} : null)
          }
        />
        Détailler par billet et pièce
      </label>
      {detailed && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {CASH_DENOMINATIONS.map((d) => (
            <label key={d.key} className="flex items-center justify-between gap-2 text-sm">
              <span>{d.label}</span>
              <input
                aria-label={`Nombre : ${d.label}`}
                className="w-20 rounded-lg border border-slate-300 px-2 py-1.5 text-right"
                inputMode="numeric"
                value={count[d.key] ? String(count[d.key]) : ''}
                placeholder="0"
                onChange={(e) => {
                  const n = toInt(e.target.value) ?? 0;
                  const next = { ...count, [d.key]: n };
                  if (!n) delete next[d.key];
                  onChange(String(countTotal(next)), next);
                }}
              />
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

/** Ouverture de la session de caisse : choix de la caisse et fonds initial (C-01). */
export function OpenCashSession({ onOpened }: { onOpened: (s: CashSession) => void }) {
  const [drawers, setDrawers] = useState<Drawer[] | null>(null);
  const [drawerId, setDrawerId] = useState('');
  const [total, setTotal] = useState('');
  const [count, setCount] = useState<CashCount | null>(null);
  // Même identifiant à chaque nouvel essai : un renvoi n'ouvre pas deux sessions.
  const [clientSessionId] = useState(() => crypto.randomUUID());
  const { busy, error, setError, run } = useAction();

  useEffect(() => {
    void get<Drawer[]>('/cash/drawers')
      .then((list) => {
        setDrawers(list);
        const free = list.filter((d) => d.status === 'available' && !d.openSession);
        if (free.length === 1) setDrawerId(free[0]!.id);
      })
      .catch((e: unknown) => setError(errorMessage(e)));
  }, [setError]);

  const floatXof = count ? countTotal(count) : toInt(total);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!drawerId) return setError('Choisissez une caisse');
    if (floatXof === null) return setError('Saisissez le fonds initial (0 si le tiroir est vide)');
    void run(async () =>
      onOpened(
        await post<CashSession>('/cash/sessions', { clientSessionId, drawerId, floatXof, count }),
      ),
    );
  };

  return (
    <section className="w-full rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200 sm:p-6">
      <form onSubmit={submit} className="mx-auto max-w-lg space-y-5">
        <div>
          <h2 className="text-xl font-semibold">Ouvrir ma caisse</h2>
          <p className="mt-1 text-sm text-slate-600">
            Comptez les espèces présentes dans le tiroir avant la première vente. Vous êtes
            responsable de cette caisse jusqu’à sa fermeture.
          </p>
        </div>
        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm font-medium text-slate-700">Caisse</legend>
          {drawers === null && !error && <p className="text-sm text-slate-500">Chargement…</p>}
          {drawers?.map((d) => {
            const unavailable = d.status !== 'available' || d.openSession !== null;
            return (
              <label
                key={d.id}
                className={`flex items-center gap-3 rounded-lg px-3 py-2.5 ring-1 ${
                  drawerId === d.id ? 'bg-pharvo-50 ring-pharvo-600' : 'ring-slate-200'
                } ${unavailable ? 'opacity-60' : 'cursor-pointer'}`}
              >
                <input
                  type="radio"
                  name="drawer"
                  value={d.id}
                  disabled={unavailable}
                  checked={drawerId === d.id}
                  onChange={() => setDrawerId(d.id)}
                />
                <span className="font-medium">{d.name}</span>
                <span className="ml-auto text-right text-xs text-slate-500">
                  {d.openSession
                    ? `Ouverte par ${d.openSession.userName}`
                    : d.status === 'maintenance'
                      ? 'En maintenance'
                      : d.status === 'blocked'
                        ? 'Bloquée'
                        : 'Libre'}
                </span>
              </label>
            );
          })}
        </fieldset>
        <CashAmount
          label="Fonds initial (F CFA)"
          total={total}
          count={count}
          onChange={(t, c) => {
            setTotal(t);
            setCount(c);
          }}
        />
        <ErrorBox error={error} />
        <Button type="submit" className="w-full py-3 text-lg" disabled={busy}>
          {busy ? 'Ouverture…' : 'Ouvrir ma caisse'}
        </Button>
      </form>
    </section>
  );
}

/** Ma caisse : fonds théorique et encaissements en temps réel (C-01, PRD §9). */
export function CashSummary({ session, onClose }: { session: CashSession; onClose: () => void }) {
  const t = session.totals;
  return (
    <div className="space-y-3">
      <div>
        <div className="text-sm text-slate-500">
          {session.drawerName} · ouverte à {time(session.openedAt)}
        </div>
        <div className="mt-1 flex items-baseline justify-between gap-2">
          <span className="text-sm font-medium text-slate-700">Espèces attendues</span>
          <span className="text-2xl font-bold" aria-label="Espèces attendues dans le tiroir">
            {fmtXof(t.expectedCashXof)}
          </span>
        </div>
      </div>
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-sm">
        <dt className="text-slate-500">Fonds initial</dt>
        <dd className="text-right">{fmtXof(session.openingFloatXof)}</dd>
        {PAYMENT_METHODS.map((m) => (
          <div key={m} className="contents">
            <dt className="text-slate-500">{PAYMENT_METHOD_LABELS[m]}</dt>
            <dd className="text-right">{fmtXof(t.byMethod[m])}</dd>
          </div>
        ))}
        <dt className="text-slate-500">
          {t.saleCount} vente{t.saleCount > 1 ? 's' : ''}
        </dt>
        <dd className="text-right font-medium">{fmtXof(t.salesTotalXof)}</dd>
        {t.repayments && t.repayments.count > 0 && (
          <>
            <dt className="text-slate-500">
              {t.repayments.count} remboursement{t.repayments.count > 1 ? 's' : ''} de crédit
            </dt>
            <dd className="text-right font-medium">{fmtXof(t.repayments.totalXof)}</dd>
          </>
        )}
      </dl>
      <Button variant="secondary" className="w-full" onClick={onClose}>
        Fermer ma caisse
      </Button>
    </div>
  );
}

/**
 * Fermeture : la personne compte le tiroir sans voir le montant attendu (comptage à l'aveugle),
 * puis l'écart s'affiche. La passation à deux personnes arrive au sprint S8.
 */
export function CloseCashSession({
  session,
  onCancel,
  onClosed,
}: {
  session: CashSession;
  onCancel: () => void;
  onClosed: (s: CashSession) => void;
}) {
  const [total, setTotal] = useState('');
  const [count, setCount] = useState<CashCount | null>(null);
  const [note, setNote] = useState('');
  const { busy, error, setError, run } = useAction();
  const countedXof = count ? countTotal(count) : toInt(total);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (countedXof === null) return setError('Saisissez le montant compté');
    void run(async () =>
      onClosed(
        await post<CashSession>('/cash/sessions/current/close', {
          countedXof,
          count,
          note: note.trim() || null,
        }),
      ),
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="close-title"
      className="fixed inset-0 z-20 grid place-items-center overflow-y-auto bg-slate-900/50 p-3"
    >
      <form
        onSubmit={submit}
        className="w-full max-w-lg space-y-4 rounded-2xl bg-white p-5 shadow-xl sm:p-6"
      >
        <h2 id="close-title" className="text-lg font-semibold">
          Fermer {session.drawerName}
        </h2>
        <p className="text-sm text-slate-600">
          Comptez toutes les espèces du tiroir et saisissez le montant. L’écart éventuel avec le
          montant attendu sera enregistré à votre nom.
        </p>
        <CashAmount
          label="Espèces comptées (F CFA)"
          total={total}
          count={count}
          onChange={(t, c) => {
            setTotal(t);
            setCount(c);
          }}
        />
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-slate-700">
            Commentaire (facultatif)
          </span>
          <input
            className={inputClass}
            value={note}
            maxLength={300}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        <ErrorBox error={error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            Annuler
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? 'Fermeture…' : 'Fermer ma caisse'}
          </Button>
        </div>
      </form>
    </div>
  );
}

/** Récapitulatif après fermeture : montant attendu, compté, écart. */
export function ClosedSummary({ session, onDone }: { session: CashSession; onDone: () => void }) {
  const gap = session.closingGapXof ?? 0;
  return (
    <section className="w-full rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200 sm:p-6">
      <div className="mx-auto max-w-md space-y-4 text-center">
        <h2 className="text-xl font-semibold">{session.drawerName} fermée</h2>
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2 text-left">
          <dt className="text-slate-500">Espèces attendues</dt>
          <dd className="text-right">{fmtXof(session.closingExpectedXof ?? 0)}</dd>
          <dt className="text-slate-500">Espèces comptées</dt>
          <dd className="text-right">{fmtXof(session.closingCountedXof ?? 0)}</dd>
          <dt className="font-medium">Écart</dt>
          <dd className={`text-right font-bold ${gap === 0 ? 'text-emerald-700' : 'text-red-700'}`}>
            {gap === 0 ? 'Aucun' : `${gap > 0 ? '+' : '−'} ${fmtXof(Math.abs(gap))}`}
          </dd>
        </dl>
        {gap !== 0 && (
          <p className="text-sm text-slate-600">
            {gap < 0 ? 'Il manque de l’argent dans le tiroir.' : 'Il y a plus d’argent que prévu.'}{' '}
            L’écart est enregistré et visible par le titulaire.
          </p>
        )}
        <Button className="w-full" onClick={onDone}>
          Terminer
        </Button>
      </div>
    </section>
  );
}
