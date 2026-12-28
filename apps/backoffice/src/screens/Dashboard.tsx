import {
  DASHBOARD_PERIOD_LABELS,
  DASHBOARD_PERIODS,
  INDICATOR_KEYS,
  INDICATORS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  type DashboardPeriodKind,
  type DashboardView,
  type DrillRef,
  type DrillRow,
  type IndicatorKey,
  type PaymentMethod,
} from '@pharvo/domain';
import { useEffect, useState, type ReactNode } from 'react';
import { get } from '../api';
import { ExportButtons } from './ExportButtons';
import {
  Badge,
  Button,
  Card,
  ErrorBox,
  formatDate,
  formatDay,
  formatXof,
  inputClass,
  Modal,
  PageHeader,
  titleShape,
  titleTone,
  useResource,
} from '../ui';

/** Mise à jour automatique (décision S11) : toutes les minutes tant que l'écran est ouvert. */
export const REFRESH_MS = 60_000;

interface OperationDetail {
  id: string;
  type: string;
  label: string;
  authorName: string;
  deviceName: string;
  drawerName: string | null;
  localTs: string;
  serverTs: string;
  amountXof: number | null;
  reason: string | null;
  linked: { id: string; label: string; at: string } | null;
  history: { id: string; label: string; at: string; authorName: string; reason: string | null }[];
  sale: {
    saleNo: number;
    lines: { lineNo: number; productName: string; quantity: number; lineTotalXof: number }[];
    payments: { method: PaymentMethod; amountXof: number; reference: string | null }[];
    discount: { amountXof: number; reason: string } | null;
  } | null;
}

interface SessionDetail {
  drawerName: string;
  userName: string;
  deviceName: string;
  status: 'open' | 'closed';
  openedAt: string;
  closedAt: string | null;
  openingFloatXof: number;
  closingCountedXof: number | null;
  closingGapXof: number | null;
  totals: { expectedCashXof: number };
}

const query = (kind: DashboardPeriodKind, day: string) =>
  `period=${kind}${day ? `&day=${day}` : ''}`;

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString('fr-FR', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Africa/Dakar',
  });

function periodText(v: DashboardView): string {
  const p = v.period;
  if (p.kind === 'day') return `Journée de caisse du ${formatDay(p.firstDay)}`;
  return `Du ${formatDay(p.firstDay)} au ${formatDay(p.lastDay)}`;
}

/** Contenu de chaque carte : chiffre principal et lignes d'explication. */
function figures(k: IndicatorKey, v: DashboardView): { main: string; lines: ReactNode[] } {
  switch (k) {
    case 'net_revenue':
      return {
        main: formatXof(v.netRevenue.netXof),
        lines: [
          `${v.netRevenue.salesCount} ticket(s) : ${formatXof(v.netRevenue.salesXof)}`,
          `dont remises accordées : ${formatXof(v.netRevenue.discountsXof)}`,
          `Annulations : −${formatXof(v.netRevenue.cancelsXof)}`,
          `Retours : −${formatXof(v.netRevenue.returnsXof)}`,
        ],
      };
    case 'payments': {
      const total = PAYMENT_METHODS.reduce((t, m) => t + v.payments.byMethod[m], 0);
      return {
        main: formatXof(total),
        lines: [
          ...PAYMENT_METHODS.map(
            (m) => `${PAYMENT_METHOD_LABELS[m]} : ${formatXof(v.payments.byMethod[m])}`,
          ),
          `Remboursements de crédit reçus : ${formatXof(v.payments.repaymentsXof)}`,
        ],
      };
    }
    case 'cash_balance':
      return {
        main: formatXof(v.cashBalance.openExpectedXof),
        lines: [
          'Espèces attendues dans les caisses ouvertes',
          ...v.cashBalance.sessions.map(
            (s) =>
              `${s.drawerName} · ${s.userName} : ${formatXof(s.expectedCashXof)}${
                s.status === 'open' ? ' (ouverte)' : ' (fermée)'
              }`,
          ),
        ],
      };
    case 'cash_gaps':
      return {
        main: `${v.cashGaps.count}`,
        lines: [
          `Manquants : ${formatXof(v.cashGaps.shortXof)}`,
          `Excédents : ${formatXof(v.cashGaps.overXof)}`,
        ],
      };
    case 'operations': {
      const o = v.operations;
      return {
        main: `${o.sales.count}`,
        lines: [
          `Ventes : ${o.sales.count} · ${formatXof(o.sales.totalXof)}`,
          `Annulations : ${o.cancels.count} · ${formatXof(o.cancels.totalXof)}`,
          `Retours : ${o.returns.count} · ${formatXof(o.returns.totalXof)}`,
          `Remises : ${o.discounts.count} · ${formatXof(o.discounts.totalXof)}`,
          `Entrées et sorties de caisse : ${o.cashMovements}`,
          `Corrections de paiement : ${o.paymentCorrections}`,
        ],
      };
    }
    case 'stockouts':
      return {
        main: `${v.stockouts.zero + v.stockouts.belowMin}`,
        lines: [`À zéro : ${v.stockouts.zero}`, `Sous le stock minimum : ${v.stockouts.belowMin}`],
      };
    case 'expiring':
      return {
        main: `${v.expiring.soon + v.expiring.expired}`,
        lines: [
          `Périmés encore en stock : ${v.expiring.expired}`,
          `Expirent dans les ${v.expiring.warningDays} jours : ${v.expiring.soon}`,
        ],
      };
    case 'open_issues': {
      const i = v.openIssues;
      return {
        main: `${i.anomalies.count + i.offlinePending + i.validationsPending}`,
        lines: [
          `Écarts de caisse non résolus : ${i.anomalies.count} (${formatXof(i.anomalies.gapXof)})`,
          `Ventes hors-ligne à résoudre : ${i.offlinePending}`,
          `Validations en attente : ${i.validationsPending}`,
        ],
      };
    }
    case 'activity':
      return {
        main: `${v.activity.reduce((t, a) => t + a.salesCount, 0)}`,
        lines: v.activity.map(
          (a) =>
            `${a.name}${a.groupName ? ` (${a.groupName})` : ''} : ${a.salesCount} vente(s) · ${formatXof(
              a.salesXof,
            )}${a.authors.length ? ` — ${a.authors.join(', ')}` : ''}`,
        ),
      };
  }
}

/**
 * Tableau de bord gérant (S11, PRD Epic G ; ADR-0025) : 9 indicateurs avec formule, période,
 * source et heure d'actualisation. Un clic ouvre la liste des opérations, un second leur détail.
 */
export function DashboardScreen() {
  const [kind, setKind] = useState<DashboardPeriodKind>('day');
  const [day, setDay] = useState('');
  const [open, setOpen] = useState<IndicatorKey | null>(null);
  const view = useResource(() => get<DashboardView>(`/dashboard?${query(kind, day)}`), [kind, day]);
  const { reload } = view;
  useEffect(() => {
    const t = setInterval(reload, REFRESH_MS);
    return () => clearInterval(t);
  }, [kind, day]);
  // Réponse inattendue (API plus ancienne, simulation de test) : on n’affiche rien plutôt que de planter.
  const v = view.data?.period ? view.data : null;

  return (
    <>
      <PageHeader
        title="Tableau de bord"
        subtitle={
          v
            ? `${periodText(v)}${v.scope === 'team' ? ' · votre équipe' : v.scope === 'own' ? ' · vos opérations' : ''}. Chaque chiffre s’ouvre sur les opérations qui le composent.`
            : undefined
        }
        actions={
          <Button variant="secondary" onClick={() => view.reload()}>
            Actualiser
          </Button>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Période" className="flex flex-wrap gap-2">
          {DASHBOARD_PERIODS.map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={kind === k}
              onClick={() => setKind(k)}
              className={`rounded-full px-3 py-1 text-sm ring-1 ${
                kind === k
                  ? 'bg-pharvo-700 text-white ring-pharvo-700'
                  : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50'
              }`}
            >
              {DASHBOARD_PERIOD_LABELS[k]}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Jusqu’au
          <input
            type="date"
            aria-label="Journée de caisse"
            className={`${inputClass} w-auto`}
            value={day || v?.period.day || ''}
            onChange={(e) => setDay(e.target.value)}
          />
        </label>
        {day && (
          <Button variant="secondary" onClick={() => setDay('')}>
            Aujourd’hui
          </Button>
        )}
        {v && (
          <span className="ml-auto text-xs text-slate-500">
            Actualisé à {time(v.generatedAt)} · mise à jour chaque minute
          </span>
        )}
      </div>
      <ErrorBox error={view.error} />
      {!v && !view.error && <p className="text-sm text-slate-500">Chargement…</p>}
      {v && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {INDICATOR_KEYS.map((k, i) => (
            <IndicatorCard key={k} k={k} tone={titleTone(i)} v={v} onOpen={() => setOpen(k)} />
          ))}
        </div>
      )}
      {open && v && (
        <ItemsModal k={open} v={v} q={query(kind, day)} onClose={() => setOpen(null)} />
      )}
    </>
  );
}

function IndicatorCard({
  k,
  tone,
  v,
  onOpen,
}: {
  k: IndicatorKey;
  tone: ReturnType<typeof titleTone>;
  v: DashboardView;
  onOpen: () => void;
}) {
  const def = INDICATORS[k];
  const caveats = v.notDefinitive[k] ?? [];
  const f = figures(k, v);
  return (
    <Card className={`flex flex-col border-t-4 p-4 ${tone.edge}`}>
      <div className="flex items-center justify-between gap-2">
        <h2 className={`-ml-4 pl-4 ${titleShape} ${tone.title}`}>{def.label}</h2>
        {caveats.length > 0 ? (
          <Badge tone="amber">Non définitif</Badge>
        ) : (
          <Badge tone="green">Définitif</Badge>
        )}
      </div>
      <button
        type="button"
        onClick={onOpen}
        aria-label={`${def.label} : voir le détail`}
        className="mt-2 text-left text-2xl font-semibold text-pharvo-700 hover:underline"
      >
        {f.main}
      </button>
      <ul className="mt-2 space-y-0.5 text-sm text-slate-600">
        {f.lines.map((l, i) => (
          <li key={i}>{l}</li>
        ))}
      </ul>
      {caveats.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs text-amber-800">
          {caveats.map((c) => (
            <li key={c}>⚠ {c}</li>
          ))}
        </ul>
      )}
      <dl className="mt-auto space-y-0.5 border-t border-slate-100 pt-2 text-xs text-slate-500">
        <div>
          <dt className="inline font-medium">Formule : </dt>
          <dd className="inline">{def.formula}</dd>
        </div>
        <div>
          <dt className="inline font-medium">Période : </dt>
          <dd className="inline">{def.periodic ? periodText(v) : 'état actuel'}</dd>
        </div>
        <div>
          <dt className="inline font-medium">Source : </dt>
          <dd className="inline">{def.source}</dd>
        </div>
        <div>
          <dt className="inline font-medium">Actualisé à : </dt>
          <dd className="inline">{time(v.generatedAt)}</dd>
        </div>
      </dl>
      <Button variant="secondary" onClick={onOpen}>
        {def.drill}
      </Button>
    </Card>
  );
}

function ItemsModal({
  k,
  v,
  q,
  onClose,
}: {
  k: IndicatorKey;
  v: DashboardView;
  q: string;
  onClose: () => void;
}) {
  const def = INDICATORS[k];
  const items = useResource(() => get<DrillRow[]>(`/dashboard/${k}/items?${q}`), [k, q]);
  const [ref, setRef] = useState<DrillRef | null>(null);
  return (
    <Modal title={def.label} onClose={onClose} wide>
      {ref ? (
        <RefDetail target={ref} onOpen={setRef} onBack={() => setRef(null)} />
      ) : (
        <>
          <p className="text-sm text-slate-600">
            {def.drill} · {def.periodic ? periodText(v) : 'état actuel'}
          </p>
          <ExportButtons path={`/exports/dashboard/${k}?${q}`} />
          <ErrorBox error={items.error} />
          {!items.data && !items.error && <p className="text-sm text-slate-500">Chargement…</p>}
          {items.data?.length === 0 && (
            <p className="text-sm text-slate-500">Aucune opération sur cette période.</p>
          )}
          <ul className="divide-y divide-slate-100">
            {items.data?.map((r) => (
              <li key={`${r.ref.kind}-${r.ref.id}-${r.label}`}>
                <button
                  type="button"
                  onClick={() => setRef(r.ref)}
                  className="flex w-full flex-wrap items-start justify-between gap-2 px-1 py-2 text-left hover:bg-slate-50"
                >
                  <span className="min-w-0">
                    <span className="block font-medium break-words">
                      {r.label} {r.pending && <Badge tone="amber">Non définitif</Badge>}
                    </span>
                    <span className="block text-xs text-slate-500">
                      {[r.at && formatDate(r.at), r.authorName, r.deviceName, r.detail]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  {r.amountXof !== null && (
                    <span className="shrink-0 font-medium">{formatXof(r.amountXof)}</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
          {items.data && items.data.length >= 500 && (
            <p className="text-xs text-slate-500">Seules les 500 plus récentes sont affichées.</p>
          )}
        </>
      )}
    </Modal>
  );
}

export function RefDetail({
  target,
  onOpen,
  onBack,
}: {
  target: DrillRef;
  onOpen: (r: DrillRef) => void;
  onBack: () => void;
}) {
  return (
    <div className="space-y-3">
      <Button variant="secondary" onClick={onBack}>
        ← Retour à la liste
      </Button>
      {target.kind === 'operation' && <OperationView id={target.id} onOpen={onOpen} />}
      {target.kind === 'session' && <SessionView id={target.id} />}
      {target.kind === 'product' && (
        <GoTo text="Le détail du produit et ses mouvements sont dans l’écran Stock." hash="stock" />
      )}
      {target.kind === 'offline' && (
        <GoTo
          text="Cette vente faite sans Internet attend une décision dans l’écran Ventes hors-ligne."
          hash="offline"
        />
      )}
    </div>
  );
}

function GoTo({ text, hash }: { text: string; hash: string }) {
  return (
    <div className="space-y-2 text-sm text-slate-600">
      <p>{text}</p>
      <a href={`#${hash}`} className="font-medium text-pharvo-700 underline">
        Ouvrir l’écran
      </a>
    </div>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-2 text-sm">
      <dt className="text-slate-500">{label}</dt>
      <dd className="font-medium">{children}</dd>
    </div>
  );
}

function OperationView({ id, onOpen }: { id: string; onOpen: (r: DrillRef) => void }) {
  const op = useResource(() => get<OperationDetail>(`/operations/${id}`), [id]);
  if (op.error) return <ErrorBox error={op.error} />;
  const o = op.data;
  if (!o) return <p className="text-sm text-slate-500">Chargement…</p>;
  return (
    <div className="space-y-3">
      <h3 className="font-semibold">
        {o.label}
        {o.sale ? ` · ticket n° ${o.sale.saleNo}` : ''}
      </h3>
      <dl className="space-y-1">
        <Line label="Auteur">{o.authorName}</Line>
        <Line label="Poste">{o.deviceName}</Line>
        {o.drawerName && <Line label="Caisse">{o.drawerName}</Line>}
        <Line label="Heure sur le poste">{formatDate(o.localTs)}</Line>
        <Line label="Reçue par le serveur">{formatDate(o.serverTs)}</Line>
        {o.amountXof !== null && <Line label="Montant">{formatXof(o.amountXof)}</Line>}
        {o.reason && <Line label="Motif">{o.reason}</Line>}
      </dl>
      {o.sale && (
        <div className="space-y-1 text-sm">
          <h4 className="font-medium">Articles</h4>
          <ul>
            {o.sale.lines.map((l) => (
              <li key={l.lineNo} className="flex justify-between gap-2">
                <span>
                  {l.quantity} × {l.productName}
                </span>
                <span>{formatXof(l.lineTotalXof)}</span>
              </li>
            ))}
          </ul>
          {o.sale.discount && (
            <p className="text-slate-600">
              Remise : {formatXof(o.sale.discount.amountXof)} ({o.sale.discount.reason})
            </p>
          )}
          <h4 className="font-medium">Paiements</h4>
          <ul>
            {o.sale.payments.map((p) => (
              <li key={p.method} className="flex justify-between gap-2">
                <span>
                  {PAYMENT_METHOD_LABELS[p.method]}
                  {p.reference ? ` · ${p.reference}` : ''}
                </span>
                <span>{formatXof(p.amountXof)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {o.linked && (
        <p className="text-sm">
          Se rapporte à :{' '}
          <button
            type="button"
            className="font-medium text-pharvo-700 underline"
            onClick={() => onOpen({ kind: 'operation', id: o.linked!.id })}
          >
            {o.linked.label} du {formatDate(o.linked.at)}
          </button>
        </p>
      )}
      <div className="space-y-1 text-sm">
        <h4 className="font-medium">Historique</h4>
        {o.history.length === 0 ? (
          <p className="text-slate-500">Aucune opération ultérieure sur celle-ci.</p>
        ) : (
          <ul className="space-y-1">
            {o.history.map((h) => (
              <li key={h.id}>
                <button
                  type="button"
                  className="text-left text-pharvo-700 underline"
                  onClick={() => onOpen({ kind: 'operation', id: h.id })}
                >
                  {formatDate(h.at)} · {h.label} · {h.authorName}
                </button>
                {h.reason && <span className="text-slate-500"> — {h.reason}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function SessionView({ id }: { id: string }) {
  const s = useResource(() => get<SessionDetail>(`/cash/sessions/${id}`), [id]);
  if (s.error) return <ErrorBox error={s.error} />;
  const d = s.data;
  if (!d) return <p className="text-sm text-slate-500">Chargement…</p>;
  return (
    <div className="space-y-3">
      <h3 className="font-semibold">
        {d.drawerName} · {d.userName}{' '}
        <Badge tone={d.status === 'open' ? 'amber' : 'slate'}>
          {d.status === 'open' ? 'Ouverte' : 'Fermée'}
        </Badge>
      </h3>
      <dl className="space-y-1">
        <Line label="Poste">{d.deviceName}</Line>
        <Line label="Ouverte le">{formatDate(d.openedAt)}</Line>
        {d.closedAt && <Line label="Fermée le">{formatDate(d.closedAt)}</Line>}
        <Line label="Fonds initial">{formatXof(d.openingFloatXof)}</Line>
        <Line label="Espèces attendues">{formatXof(d.totals.expectedCashXof)}</Line>
        {d.closingCountedXof !== null && (
          <Line label="Compté à la fermeture">{formatXof(d.closingCountedXof)}</Line>
        )}
        {d.closingGapXof !== null && <Line label="Écart">{formatXof(d.closingGapXof)}</Line>}
      </dl>
      <a href="#cash" className="text-sm font-medium text-pharvo-700 underline">
        Ouvrir l’écran Caisses et sessions
      </a>
    </div>
  );
}
