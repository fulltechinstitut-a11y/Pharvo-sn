import {
  CASH_DENOMINATIONS,
  countTotal,
  ELECTRONIC_METHODS,
  type ElectronicAmounts,
  type ElectronicMethod,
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
  /** Rapprochement des paiements électroniques à la fin de la session (ADR-0015). */
  closingElectronic?: {
    declared: ElectronicAmounts;
    expected: ElectronicAmounts;
    gaps: ElectronicAmounts;
  } | null;
  totals: {
    saleCount: number;
    salesTotalXof: number;
    byMethod: Record<PaymentMethod, number>;
    /** Remboursements de crédit client encaissés dans la session. */
    repayments?: { count: number; totalXof: number; byMethod: Record<string, number> };
    /** Entrées, sorties et dépôts de la session (ADR-0020). */
    movements?: { count: number; inXof: number; outXof: number; depositsXof: number };
    /** Ventes hors-ligne encaissées ici mais non enregistrées (ADR-0024). */
    offlineUnrecorded?: { count: number; totalXof: number; cashXof: number };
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

type ElectronicInput = Record<ElectronicMethod, string>;
const EMPTY_ELECTRONIC: ElectronicInput = { wave: '', orange_money: '', card: '' };
const ELECTRONIC_HINTS: Record<ElectronicMethod, string> = {
  wave: 'téléphone marchand Wave',
  orange_money: 'téléphone marchand Orange Money',
  card: 'relevé du terminal de paiement',
};

/** Montants électroniques déclarés : vide = 0 ; null si une saisie est invalide. */
function parseElectronic(v: ElectronicInput): ElectronicAmounts | null {
  const out = { wave: 0, orange_money: 0, card: 0 };
  for (const m of ELECTRONIC_METHODS) {
    if (v[m].trim() === '') continue;
    const n = toInt(v[m]);
    if (n === null) return null;
    out[m] = n;
  }
  return out;
}

/**
 * Rapprochement des paiements électroniques (ADR-0015) : la personne recopie les totaux de ses
 * relevés, sans voir le montant attendu. Un écart ouvre une anomalie.
 */
function ElectronicFields({
  value,
  onChange,
}: {
  value: ElectronicInput;
  onChange: (v: ElectronicInput) => void;
}) {
  return (
    <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3">
      <legend className="px-1 text-sm font-medium text-slate-700">
        Paiements électroniques encaissés
      </legend>
      <p className="text-xs text-slate-500">
        Recopiez le total de la session vu sur chaque relevé. Laissez vide (0) si vous n’en avez pas
        encaissé.
      </p>
      {ELECTRONIC_METHODS.map((m) => (
        <label key={m} className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>
            {PAYMENT_METHOD_LABELS[m]}{' '}
            <span className="text-xs text-slate-500">({ELECTRONIC_HINTS[m]})</span>
          </span>
          <input
            aria-label={`Total ${PAYMENT_METHOD_LABELS[m]}`}
            className="w-32 rounded-lg border border-slate-300 px-2 py-1.5 text-right"
            inputMode="numeric"
            placeholder="0"
            value={value[m]}
            onChange={(e) => onChange({ ...value, [m]: e.target.value })}
          />
        </label>
      ))}
    </fieldset>
  );
}

/** Écarts électroniques après la fin de session (moyens en écart seulement). */
function ElectronicGapLines({ gaps }: { gaps: ElectronicAmounts | null | undefined }) {
  const methods = ELECTRONIC_METHODS.filter((m) => gaps && gaps[m] !== 0);
  if (!gaps || !methods.length) return null;
  return (
    <>
      {methods.map((m) => (
        <div key={m} className="contents">
          <dt className="font-medium">Écart {PAYMENT_METHOD_LABELS[m]}</dt>
          <dd className="text-right font-bold text-red-700">{signed(gaps[m])}</dd>
        </div>
      ))}
    </>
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
export function CashSummary({
  session,
  onClose,
  onHandover,
}: {
  session: CashSession;
  onClose: () => void;
  /** Passation à un collègue sans fermer la caisse (S8) ; absent sans le droit. */
  onHandover?: () => void;
}) {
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
        {t.movements && t.movements.inXof > 0 && (
          <>
            <dt className="text-slate-500">Entrées de caisse</dt>
            <dd className="text-right">+{fmtXof(t.movements.inXof)}</dd>
          </>
        )}
        {t.movements && t.movements.outXof > 0 && (
          <>
            <dt className="text-slate-500">Sorties de caisse</dt>
            <dd className="text-right">−{fmtXof(t.movements.outXof)}</dd>
          </>
        )}
        {t.movements && t.movements.depositsXof > 0 && (
          <>
            <dt className="text-slate-500">Dépôts</dt>
            <dd className="text-right">−{fmtXof(t.movements.depositsXof)}</dd>
          </>
        )}
      </dl>
      {t.offlineUnrecorded && t.offlineUnrecorded.count > 0 && (
        <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-300">
          {t.offlineUnrecorded.count} vente(s) hors-ligne encaissée(s) ici mais non enregistrée(s) (
          {fmtXof(t.offlineUnrecorded.totalXof)}, dont {fmtXof(t.offlineUnrecorded.cashXof)} en
          espèces) : en attente de décision ou rejetée(s). Elles ne sont pas dans les totaux.
        </p>
      )}
      {onHandover && (
        <Button className="w-full" onClick={onHandover}>
          Passer la caisse
        </Button>
      )}
      <Button variant="secondary" className="w-full" onClick={onClose}>
        Fermer ma caisse
      </Button>
    </div>
  );
}

/**
 * Fermeture : la personne compte le tiroir sans voir le montant attendu (comptage à l'aveugle),
 * puis l'écart s'affiche. Pour passer la caisse à un collègue sans la fermer : HandoverDialog.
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
  const [electronic, setElectronic] = useState<ElectronicInput>(EMPTY_ELECTRONIC);
  const { busy, error, setError, run } = useAction();
  const countedXof = count ? countTotal(count) : toInt(total);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (countedXof === null) return setError('Saisissez le montant compté');
    const declared = parseElectronic(electronic);
    if (!declared) return setError('Montant électronique invalide');
    void run(async () =>
      onClosed(
        await post<CashSession>('/cash/sessions/current/close', {
          countedXof,
          count,
          note: note.trim() || null,
          electronic: declared,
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
          Comptez toutes les espèces du tiroir et recopiez vos relevés Wave, Orange Money et carte.
          L’écart éventuel avec le montant attendu sera enregistré à votre nom.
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
        <ElectronicFields value={electronic} onChange={setElectronic} />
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
          <ElectronicGapLines gaps={session.closingElectronic?.gaps} />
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

export interface Handover {
  id: string;
  drawerName: string;
  fromUserName: string;
  toUserName: string;
  expectedXof: number;
  outgoingCountedXof: number;
  incomingCountedXof: number;
  incomingNote: string | null;
  outgoingGapXof: number;
  countDifferenceXof: number;
  status: 'accepted' | 'reserved';
  /** Écarts électroniques du sortant (ajoutés par le poste à partir de la session close). */
  electronicGaps?: ElectronicAmounts | null;
}

const signed = (n: number) => (n === 0 ? 'Aucun' : `${n > 0 ? '+' : '−'} ${fmtXof(Math.abs(n))}`);

/**
 * Passation (S8, ADR-0013), sur ce poste, en deux temps :
 * 1. le sortant compte le tiroir sans voir le montant attendu ;
 * 2. l'entrant s'identifie et recompte sans voir le chiffre du sortant. Si les deux comptes
 *    diffèrent, il recompte ou accepte « avec réserve » en l'expliquant.
 * La caisse n'est pas fermée : l'entrant continue dans sa propre session.
 */
export function HandoverDialog({
  session,
  onCancel,
  onDone,
}: {
  session: CashSession;
  onCancel: () => void;
  onDone: (h: Handover) => void;
}) {
  // Mêmes identifiants à chaque nouvel essai : une passation n'est jamais enregistrée deux fois.
  const [ids] = useState(() => ({
    clientHandoverId: crypto.randomUUID(),
    clientSessionId: crypto.randomUUID(),
  }));
  const [step, setStep] = useState<'outgoing' | 'incoming'>('outgoing');
  const [outTotal, setOutTotal] = useState('');
  const [outCount, setOutCount] = useState<CashCount | null>(null);
  const [outNote, setOutNote] = useState('');
  const [outElectronic, setOutElectronic] = useState<ElectronicInput>(EMPTY_ELECTRONIC);
  const [login, setLogin] = useState('');
  const [secret, setSecret] = useState('');
  const [inTotal, setInTotal] = useState('');
  const [inCount, setInCount] = useState<CashCount | null>(null);
  const [reserve, setReserve] = useState('');
  const [withReserve, setWithReserve] = useState(false);
  // Différence constatée après le recomptage de l'entrant (null : pas encore comparé).
  const [mismatch, setMismatch] = useState<number | null>(null);
  const { busy, error, setError, run } = useAction();
  const outXof = outCount ? countTotal(outCount) : toInt(outTotal);
  const inXof = inCount ? countTotal(inCount) : toInt(inTotal);

  const nextStep = (e: FormEvent) => {
    e.preventDefault();
    if (outXof === null) return setError('Saisissez le montant compté');
    if (!parseElectronic(outElectronic)) return setError('Montant électronique invalide');
    setError(null);
    setStep('incoming');
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!login.trim() || !secret) return setError("Identifiant et PIN de l'entrant obligatoires");
    if (inXof === null) return setError('Saisissez le montant recompté');
    const diff = inXof - outXof!;
    if (diff !== 0 && reserve.trim().length < 3) {
      setMismatch(diff);
      setWithReserve(true);
      return setError(null);
    }
    void run(async () => {
      const r = await post<{ handover: Handover; closed: CashSession }>(
        '/cash/sessions/current/handover',
        {
          ...ids,
          outgoing: {
            countedXof: outXof,
            count: outCount,
            note: outNote.trim() || null,
            electronic: parseElectronic(outElectronic),
          },
          incomingUser: { login: login.trim(), secret },
          incoming: {
            countedXof: inXof,
            count: inCount,
            note: withReserve && reserve.trim() ? reserve.trim() : null,
          },
        },
      );
      onDone({ ...r.handover, electronicGaps: r.closed?.closingElectronic?.gaps ?? null });
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="handover-title"
      className="fixed inset-0 z-20 grid place-items-center overflow-y-auto bg-slate-900/50 p-3"
    >
      {step === 'outgoing' ? (
        <form
          onSubmit={nextStep}
          className="w-full max-w-lg space-y-4 rounded-2xl bg-white p-5 shadow-xl sm:p-6"
        >
          <h2 id="handover-title" className="text-lg font-semibold">
            Passer {session.drawerName}
          </h2>
          <p className="text-sm font-medium text-pharvo-700">Étape 1 sur 2 : vous comptez</p>
          <p className="text-sm text-slate-600">
            Comptez toutes les espèces du tiroir et recopiez vos relevés Wave, Orange Money et
            carte. L’écart éventuel avec le montant attendu sera enregistré à votre nom. La caisse
            ne sera pas fermée.
          </p>
          <CashAmount
            label="Espèces comptées par vous (F CFA)"
            total={outTotal}
            count={outCount}
            onChange={(t, c) => {
              setOutTotal(t);
              setOutCount(c);
            }}
          />
          <ElectronicFields value={outElectronic} onChange={setOutElectronic} />
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-700">
              Consignes ou commentaire (facultatif)
            </span>
            <input
              className={inputClass}
              value={outNote}
              maxLength={300}
              onChange={(e) => setOutNote(e.target.value)}
            />
          </label>
          <ErrorBox error={error} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={onCancel}>
              Annuler
            </Button>
            <Button type="submit">Suivant : l’entrant</Button>
          </div>
        </form>
      ) : (
        <form
          onSubmit={submit}
          className="w-full max-w-lg space-y-4 rounded-2xl bg-white p-5 shadow-xl sm:p-6"
        >
          <h2 id="handover-title" className="text-lg font-semibold">
            Reprendre {session.drawerName}
          </h2>
          <p className="text-sm font-medium text-pharvo-700">
            Étape 2 sur 2 : la personne qui prend la caisse
          </p>
          <p className="text-sm text-slate-600">
            Identifiez-vous, puis recomptez vous-même le tiroir. Vous devenez responsable du montant
            que vous comptez.
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-sm font-medium text-slate-700">
                Votre identifiant
              </span>
              <input
                className={inputClass}
                autoComplete="off"
                value={login}
                onChange={(e) => setLogin(e.target.value)}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-medium text-slate-700">Votre PIN</span>
              <input
                type="password"
                inputMode="numeric"
                className={inputClass}
                autoComplete="off"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
              />
            </label>
          </div>
          <CashAmount
            label="Espèces recomptées par vous (F CFA)"
            total={inTotal}
            count={inCount}
            onChange={(t, c) => {
              setInTotal(t);
              setInCount(c);
              setMismatch(null);
            }}
          />
          {mismatch !== null && (
            <p
              role="alert"
              className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200"
            >
              Les deux comptes ne correspondent pas ({signed(mismatch)}). Recomptez ensemble et
              corrigez votre montant, ou acceptez avec réserve en expliquant.
            </p>
          )}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={withReserve}
              onChange={(e) => setWithReserve(e.target.checked)}
            />
            J’accepte avec réserve
          </label>
          {withReserve && (
            <label className="block">
              <span className="mb-1 block text-sm font-medium text-slate-700">
                Motif de la réserve
              </span>
              <input
                className={inputClass}
                value={reserve}
                maxLength={300}
                onChange={(e) => setReserve(e.target.value)}
              />
            </label>
          )}
          <ErrorBox error={error} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={() => setStep('outgoing')} disabled={busy}>
              Retour
            </Button>
            <Button type="submit" disabled={busy || (withReserve && reserve.trim().length < 3)}>
              {busy ? 'Enregistrement…' : 'Valider la passation'}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Après la passation : résultat pour les deux personnes, puis verrouillage du poste. */
export function HandoverSummary({ handover, onDone }: { handover: Handover; onDone: () => void }) {
  const gap = handover.outgoingGapXof;
  return (
    <section className="w-full rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200 sm:p-6">
      <div className="mx-auto max-w-md space-y-4 text-center">
        <h2 className="text-xl font-semibold">
          {handover.drawerName} passée à {handover.toUserName}
        </h2>
        <p
          className={`rounded-lg p-2 text-sm ${
            handover.status === 'accepted'
              ? 'bg-emerald-50 text-emerald-800'
              : 'bg-amber-50 text-amber-900'
          }`}
        >
          {handover.status === 'accepted'
            ? 'Passation acceptée : les deux comptes correspondent.'
            : `Acceptée avec réserve : « ${handover.incomingNote ?? ''} »`}
        </p>
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2 text-left">
          <dt className="text-slate-500">Espèces attendues</dt>
          <dd className="text-right">{fmtXof(handover.expectedXof)}</dd>
          <dt className="text-slate-500">Compté par {handover.fromUserName}</dt>
          <dd className="text-right">{fmtXof(handover.outgoingCountedXof)}</dd>
          <dt className="font-medium">Écart de {handover.fromUserName}</dt>
          <dd className={`text-right font-bold ${gap === 0 ? 'text-emerald-700' : 'text-red-700'}`}>
            {signed(gap)}
          </dd>
          <ElectronicGapLines gaps={handover.electronicGaps} />
          <dt className="text-slate-500">Compté par {handover.toUserName}</dt>
          <dd className="text-right">{fmtXof(handover.incomingCountedXof)}</dd>
        </dl>
        <p className="text-sm text-slate-600">
          {handover.toUserName} se connecte maintenant avec son PIN pour continuer à vendre.
        </p>
        <Button className="w-full" onClick={onDone}>
          Terminer et verrouiller le poste
        </Button>
      </div>
    </section>
  );
}
