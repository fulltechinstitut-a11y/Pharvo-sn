import {
  MOVEMENT_RULES,
  SENSITIVE_REQUEST_STATUS_LABELS,
  type ApprovalMovementType,
  type SensitiveRequestStatus,
  type StockAdjustmentSettings,
} from '@pharvo/domain';
import { useEffect, useState } from 'react';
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
  useAction,
  useResource,
} from '../ui';

export interface StockAdjustmentRequest {
  id: string;
  status: SensitiveRequestStatus;
  movementType: ApprovalMovementType;
  amountXof: number;
  reason: string;
  lines: {
    lotId: string;
    lotNumber: string;
    productName: string;
    quantity: number;
    unitPriceXof: number;
  }[];
  requestedById: string;
  requestedByName: string;
  deviceName: string;
  requestedAt: string;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionComment: string | null;
}

const TONE: Record<SensitiveRequestStatus, 'amber' | 'green' | 'red'> = {
  pending: 'amber',
  approved: 'green',
  rejected: 'red',
};

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

/** Régularisations et casses au-delà du seuil, en attente d'une autre personne (ADR-0022). */
export function StockAdjustmentsSection({ status }: { status: SensitiveRequestStatus | 'all' }) {
  const { me, can } = useSession();
  const [deciding, setDeciding] = useState<{
    request: StockAdjustmentRequest;
    decision: 'approve' | 'reject';
  } | null>(null);
  const list = useResource(
    () =>
      get<StockAdjustmentRequest[]>(
        `/stock/adjustment-requests${status === 'all' ? '' : `?status=${status}`}`,
      ),
    [status],
  );
  const mayValidate = can('stock', 'validate');

  return (
    <>
      <ErrorBox error={list.error} />
      {list.data?.length === 0 && (
        <Card className="p-6 text-center text-sm text-slate-500">
          {status === 'pending'
            ? 'Aucune régularisation de stock en attente.'
            : 'Aucune régularisation de stock.'}
        </Card>
      )}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {list.data?.map((r) => {
          const own = r.requestedById === me.id;
          const canDecide = r.status === 'pending' && (me.isOwner || mayValidate) && !own;
          return (
            <Card key={r.id} className="space-y-3 p-4">
              <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
                <div className="min-w-0">
                  <div className="font-semibold break-words">
                    {MOVEMENT_RULES[r.movementType].label}
                  </div>
                  <div className="text-sm text-slate-500">
                    Demandé par {r.requestedByName} · {formatDate(r.requestedAt)}
                  </div>
                </div>
                <span className="shrink-0">
                  <Badge tone={TONE[r.status]}>{SENSITIVE_REQUEST_STATUS_LABELS[r.status]}</Badge>
                </span>
              </div>
              <ul className="space-y-1 text-sm">
                {r.lines.map((l) => (
                  <li key={l.lotId} className="flex justify-between gap-3">
                    <span className="min-w-0 break-words">
                      {signed(l.quantity)} × {l.productName} · lot{' '}
                      <span className="font-mono">{l.lotNumber}</span>
                    </span>
                    <span className="shrink-0">
                      {formatXof(Math.abs(l.quantity) * l.unitPriceXof)}
                    </span>
                  </li>
                ))}
                <li className="flex justify-between gap-3 border-t border-slate-100 pt-1 font-semibold">
                  <span>Valeur au prix de vente</span>
                  <span>{formatXof(r.amountXof)}</span>
                </li>
              </ul>
              <p className="text-sm break-words">
                <span className="text-slate-500">Motif :</span> {r.reason}
              </p>
              {r.decidedByName && (
                <p className="text-sm break-words text-slate-600">
                  {r.status === 'rejected' ? 'Refusée' : 'Validée'} par {r.decidedByName}
                  {r.decidedAt ? ` · ${formatDate(r.decidedAt)}` : ''}
                  {r.decisionComment ? ` — « ${r.decisionComment} »` : ''}
                </p>
              )}
              {r.status === 'pending' && own && (
                <p className="text-xs text-slate-500">
                  C’est votre demande : une autre personne habilitée doit la valider.
                </p>
              )}
              {canDecide && (
                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    variant="secondary"
                    onClick={() => setDeciding({ request: r, decision: 'reject' })}
                  >
                    Refuser
                  </Button>
                  <Button onClick={() => setDeciding({ request: r, decision: 'approve' })}>
                    Valider
                  </Button>
                </div>
              )}
            </Card>
          );
        })}
      </div>
      {deciding && (
        <StockDecisionModal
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

function StockDecisionModal({
  request,
  decision,
  onClose,
  onDone,
}: {
  request: StockAdjustmentRequest;
  decision: 'approve' | 'reject';
  onClose: () => void;
  onDone: () => void;
}) {
  const [comment, setComment] = useState('');
  const { busy, error, run } = useAction();
  const approve = decision === 'approve';
  return (
    <Modal
      title={approve ? 'Valider la régularisation' : 'Refuser la régularisation'}
      onClose={onClose}
    >
      <p className="text-sm text-slate-600">
        {MOVEMENT_RULES[request.movementType].label} de {formatXof(request.amountXof)}, demandée par{' '}
        {request.requestedByName}.
        {approve && ' Le stock est corrigé aussitôt, au nom du demandeur.'}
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
              post(`/stock/adjustment-requests/${request.id}/decision`, {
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

/** Seuil de la seconde validation des régularisations et des casses. */
export function StockAdjustmentSettingsCard() {
  const current = useResource(() => get<StockAdjustmentSettings>('/stock/adjustments/settings'));
  const [aboveXof, setAboveXof] = useState('');
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => {
    if (current.data) setAboveXof(String(current.data.aboveXof));
  }, [current.data]);
  return (
    <Card className="mt-6 space-y-4 p-4">
      <div>
        <h2 className="font-semibold">Règles des régularisations de stock</h2>
        <p className="text-sm text-slate-500">
          Régularisation et casse : au-delà de ce montant (quantité × prix de vente), une autre
          personne habilitée valide avant que le stock ne bouge. Sans « Stock — Valider », une
          régularisation attend toujours. Le retrait d’un lot périmé reste direct. Un rôle peut
          fixer son propre seuil ; le titulaire n’y est pas soumis.
        </p>
      </div>
      <ErrorBox error={current.error} />
      <Field label="Seconde validation des régularisations au-delà de (F CFA)">
        <input
          className={inputClass}
          inputMode="numeric"
          value={aboveXof}
          onChange={(e) => {
            setSaved(false);
            setAboveXof(e.target.value.replace(/\D/g, ''));
          }}
        />
      </Field>
      <ErrorBox error={error} />
      <div className="flex items-center justify-end gap-3">
        {saved && <span className="text-sm text-emerald-700">Règles enregistrées.</span>}
        <Button
          disabled={busy || !current.data || aboveXof === ''}
          onClick={() =>
            void run(async () => {
              await post('/stock/adjustments/settings', { aboveXof: Number(aboveXof) });
              setSaved(true);
              current.reload();
            })
          }
        >
          Enregistrer le seuil des régularisations
        </Button>
      </div>
    </Card>
  );
}
