import {
  isExternalRefund,
  PAYMENT_METHOD_LABELS,
  REFUND_ORDER,
  REVERSAL_KIND_LABELS,
  SENSITIVE_REQUEST_STATUS_LABELS,
  type PaymentMethod,
  type ReversalKind,
  type ReversalSettings,
  type SensitiveRequestStatus,
} from '@pharvo/domain';
import { useEffect, useState } from 'react';
import { get, post } from '../api';
import { useSession } from '../session';
import { PriceChangesSection, PricingSettingsCard } from './Pricing';
import { StockAdjustmentSettingsCard, StockAdjustmentsSection } from './StockAdjustments';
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

export interface ReversalRequest {
  id: string;
  status: SensitiveRequestStatus;
  kind: ReversalKind;
  saleNo: number;
  saleAt: string;
  amountXof: number;
  reason: string;
  comment: string | null;
  lines: { lineNo: number; productName: string; quantity: number; amountXof: number }[];
  refunds: Partial<Record<PaymentMethod, number>>;
  requestedById: string;
  requestedByName: string;
  deviceName: string;
  requestedAt: string;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionComment: string | null;
}

type Filter = SensitiveRequestStatus | 'all';
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'pending', label: 'En attente' },
  { key: 'approved', label: 'Validées' },
  { key: 'rejected', label: 'Refusées' },
  { key: 'all', label: 'Toutes' },
];

const TONE: Record<SensitiveRequestStatus, 'amber' | 'green' | 'red'> = {
  pending: 'amber',
  approved: 'green',
  rejected: 'red',
};

/** Texte du remboursement par moyen : ce que fait la caisse, ce qui reste à faire hors PHARVO. */
export function refundText(method: PaymentMethod, amountXof: number): string {
  if (method === 'cash') return `${formatXof(amountXof)} rendus en espèces`;
  if (method === 'credit') return `${formatXof(amountXof)} retirés de la dette du client`;
  return `${formatXof(amountXof)} à rembourser par ${PAYMENT_METHOD_LABELS[method]}`;
}

/**
 * Validations en attente (S9, ADR-0018) : annulations et retours de vente au-delà du seuil,
 * validés ou refusés par une personne habilitée qui n'est pas le demandeur.
 */
type Section = 'reversals' | 'prices' | 'stock';

export function ValidationsScreen() {
  const { can } = useSession();
  const [filter, setFilter] = useState<Filter>('pending');
  const [refresh, setRefresh] = useState(0);
  const sections: { key: Section; label: string }[] = [
    ...(can('cancellation', 'validate') ||
    can('cancellation', 'view') ||
    can('cancellation', 'cancel')
      ? [{ key: 'reversals' as const, label: 'Annulations et retours' }]
      : []),
    ...(can('discount_price', 'validate') || can('discount_price', 'view')
      ? [{ key: 'prices' as const, label: 'Changements de prix' }]
      : []),
    ...(can('stock', 'validate') || can('stock', 'create')
      ? [{ key: 'stock' as const, label: 'Régularisations de stock' }]
      : []),
  ];
  const [chosen, setChosen] = useState<Section | null>(null);
  const section = chosen ?? sections[0]?.key ?? null;
  const mayConfigure = can('settings', 'configure');

  return (
    <>
      <PageHeader
        title="Validations en attente"
        subtitle="Annulations, retours, changements de prix et régularisations de stock. Au-delà du seuil, une autre personne habilitée valide ; personne ne valide sa propre demande. Une demande en attente ne compte dans aucun total : l’ancien prix et le stock restent inchangés."
        actions={
          <Button variant="secondary" onClick={() => setRefresh((n) => n + 1)}>
            Actualiser
          </Button>
        }
      />
      {sections.length > 1 && (
        <div role="tablist" aria-label="Type de demande" className="mb-3 flex flex-wrap gap-2">
          {sections.map((x) => (
            <button
              key={x.key}
              type="button"
              role="tab"
              aria-selected={section === x.key}
              onClick={() => setChosen(x.key)}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ring-1 ${
                section === x.key
                  ? 'bg-slate-900 text-white ring-slate-900'
                  : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50'
              }`}
            >
              {x.label}
            </button>
          ))}
        </div>
      )}
      {section && (
        <div role="tablist" aria-label="Filtre" className="mb-4 flex flex-wrap gap-2">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              role="tab"
              aria-selected={filter === f.key}
              onClick={() => setFilter(f.key)}
              className={`rounded-full px-3 py-1 text-sm ring-1 ${
                filter === f.key
                  ? 'bg-pharvo-700 text-white ring-pharvo-700'
                  : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      )}
      {section === 'reversals' && <ReversalsSection key={refresh} filter={filter} />}
      {section === 'prices' && <PriceChangesSection key={refresh} status={filter} />}
      {section === 'stock' && <StockAdjustmentsSection key={refresh} status={filter} />}
      {mayConfigure && <ReversalSettingsCard />}
      {mayConfigure && <PricingSettingsCard />}
      {mayConfigure && <StockAdjustmentSettingsCard />}
    </>
  );
}

function ReversalsSection({ filter }: { filter: Filter }) {
  const { me, can } = useSession();
  const [deciding, setDeciding] = useState<{
    request: ReversalRequest;
    decision: 'approve' | 'reject';
  } | null>(null);
  const list = useResource(
    () => get<ReversalRequest[]>(`/reversals${filter === 'all' ? '' : `?status=${filter}`}`),
    [filter],
  );
  const mayValidate = can('cancellation', 'validate');

  return (
    <>
      <ErrorBox error={list.error} />
      {list.data?.length === 0 && (
        <Card className="p-6 text-center text-sm text-slate-500">
          {filter === 'pending' ? 'Aucune demande en attente.' : 'Aucune demande.'}
        </Card>
      )}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {list.data?.map((r) => {
          const own = r.requestedById === me.id;
          const canDecide = r.status === 'pending' && (me.isOwner || mayValidate) && !own;
          return (
            <RequestCard
              key={r.id}
              r={r}
              ownPending={r.status === 'pending' && own}
              onApprove={
                canDecide ? () => setDeciding({ request: r, decision: 'approve' }) : undefined
              }
              onReject={
                canDecide ? () => setDeciding({ request: r, decision: 'reject' }) : undefined
              }
            />
          );
        })}
      </div>
      {deciding && (
        <DecisionModal
          {...deciding}
          onClose={() => setDeciding(null)}
          onDone={() => {
            setDeciding(null);
            list.reload();
          }}
        />
      )}
    </>
  );
}

function RequestCard({
  r,
  ownPending,
  onApprove,
  onReject,
}: {
  r: ReversalRequest;
  ownPending: boolean;
  onApprove?: () => void;
  onReject?: () => void;
}) {
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
        <div className="min-w-0">
          <div className="font-semibold break-words">
            {REVERSAL_KIND_LABELS[r.kind]} · ticket n° {r.saleNo}
          </div>
          <div className="text-sm text-slate-500">
            Demandé par {r.requestedByName} · {r.deviceName} · {formatDate(r.requestedAt)}
          </div>
        </div>
        <span className="shrink-0">
          <Badge tone={TONE[r.status]}>{SENSITIVE_REQUEST_STATUS_LABELS[r.status]}</Badge>
        </span>
      </div>
      <ul className="space-y-1 text-sm">
        {r.lines.map((l) => (
          <li key={l.lineNo} className="flex justify-between gap-3">
            <span className="min-w-0 break-words">
              {l.quantity} × {l.productName}
            </span>
            <span className="shrink-0">{formatXof(l.amountXof)}</span>
          </li>
        ))}
        <li className="flex justify-between gap-3 border-t border-slate-100 pt-1 font-semibold">
          <span>Montant</span>
          <span aria-label="Montant de la demande">{formatXof(r.amountXof)}</span>
        </li>
      </ul>
      <ul className="space-y-0.5 text-sm text-slate-600">
        {REFUND_ORDER.filter((m) => (r.refunds[m] ?? 0) > 0).map((m) => (
          <li key={m} className={isExternalRefund(m) ? 'font-medium text-amber-800' : ''}>
            {refundText(m, r.refunds[m]!)}
          </li>
        ))}
      </ul>
      <p className="text-sm break-words">
        <span className="text-slate-500">Motif :</span> {r.reason}
        {r.comment ? ` — « ${r.comment} »` : ''}
      </p>
      <p className="text-xs text-slate-500">Vente du {formatDate(r.saleAt)}</p>
      {r.decidedByName && (
        <p className="text-sm break-words text-slate-600">
          {r.status === 'rejected' ? 'Refusée' : 'Validée'} par {r.decidedByName}
          {r.decidedAt ? ` · ${formatDate(r.decidedAt)}` : ''}
          {r.decisionComment ? ` — « ${r.decisionComment} »` : ''}
        </p>
      )}
      {r.status === 'approved' && !r.decidedByName && (
        <p className="text-xs text-slate-500">Sous le seuil : appliquée sans seconde validation.</p>
      )}
      {ownPending && (
        <p className="text-xs text-slate-500">
          C’est votre demande : une autre personne habilitée doit la valider.
        </p>
      )}
      {(onApprove || onReject) && (
        <div className="flex flex-wrap justify-end gap-2">
          {onReject && (
            <Button variant="secondary" onClick={onReject}>
              Refuser
            </Button>
          )}
          {onApprove && <Button onClick={onApprove}>Valider</Button>}
        </div>
      )}
    </Card>
  );
}

function DecisionModal({
  request,
  decision,
  onClose,
  onDone,
}: {
  request: ReversalRequest;
  decision: 'approve' | 'reject';
  onClose: () => void;
  onDone: () => void;
}) {
  const [comment, setComment] = useState('');
  const { busy, error, run } = useAction();
  const approve = decision === 'approve';
  return (
    <Modal title={approve ? 'Valider la demande' : 'Refuser la demande'} onClose={onClose}>
      <p className="text-sm text-slate-600">
        {REVERSAL_KIND_LABELS[request.kind]} du ticket n° {request.saleNo} pour{' '}
        {formatXof(request.amountXof)}, demandé par {request.requestedByName}.
        {approve &&
          ' La contre-opération est appliquée aussitôt : stock rendu, espèces sorties de la caisse du demandeur, dette diminuée.'}
      </p>
      <Field label={approve ? 'Commentaire (facultatif)' : 'Raison du refus (obligatoire)'}>
        <textarea
          className={inputClass}
          rows={3}
          maxLength={280}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
        />
      </Field>
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Annuler
        </Button>
        <Button
          disabled={busy || (!approve && comment.trim().length < 2)}
          onClick={() =>
            void run(() =>
              post(`/reversals/${request.id}/decision`, {
                decision,
                ...(comment.trim() ? { comment: comment.trim() } : {}),
              }),
            ).then((ok) => ok && onDone())
          }
        >
          {approve ? 'Valider' : 'Refuser'}
        </Button>
      </div>
    </Modal>
  );
}

/** Règles d'annulation de l'officine : délai, seuil de double validation, motifs. */
export function ReversalSettingsCard() {
  const current = useResource(() => get<ReversalSettings>('/reversals/settings'));
  const [windowDays, setWindowDays] = useState('');
  const [threshold, setThreshold] = useState('');
  const [reasons, setReasons] = useState('');
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => {
    if (!current.data) return;
    setWindowDays(String(current.data.windowDays));
    setThreshold(String(current.data.secondApprovalAboveXof));
    setReasons(current.data.reasons.join('\n'));
  }, [current.data]);

  const save = () =>
    void run(async () => {
      await post('/reversals/settings', {
        windowDays: Number(windowDays),
        secondApprovalAboveXof: Number(threshold),
        reasons: reasons
          .split('\n')
          .map((r) => r.trim())
          .filter(Boolean),
      });
      setSaved(true);
      current.reload();
    });

  return (
    <Card className="mt-6 space-y-4 p-4">
      <div>
        <h2 className="font-semibold">Règles d’annulation et de retour</h2>
        <p className="text-sm text-slate-500">
          Un rôle peut fixer son propre seuil dans « Rôles et permissions » ; sinon celui-ci
          s’applique. Le titulaire n’est jamais soumis au seuil.
        </p>
      </div>
      <ErrorBox error={current.error} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Délai pour annuler ou rembourser (jours)">
          <input
            className={inputClass}
            inputMode="numeric"
            value={windowDays}
            onChange={(e) => {
              setSaved(false);
              setWindowDays(e.target.value.replace(/\D/g, ''));
            }}
          />
        </Field>
        <Field label="Seconde validation au-delà de (F CFA)">
          <input
            className={inputClass}
            inputMode="numeric"
            value={threshold}
            onChange={(e) => {
              setSaved(false);
              setThreshold(e.target.value.replace(/\D/g, ''));
            }}
          />
        </Field>
      </div>
      <Field label="Motifs proposés" hint="Un motif par ligne. « Autre » impose un commentaire.">
        <textarea
          className={inputClass}
          rows={6}
          value={reasons}
          onChange={(e) => {
            setSaved(false);
            setReasons(e.target.value);
          }}
        />
      </Field>
      <ErrorBox error={error} />
      <div className="flex items-center justify-end gap-3">
        {saved && <span className="text-sm text-emerald-700">Règles enregistrées.</span>}
        <Button disabled={busy || !current.data} onClick={save}>
          Enregistrer les règles
        </Button>
      </div>
    </Card>
  );
}
