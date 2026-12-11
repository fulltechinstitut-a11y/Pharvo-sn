import {
  OTHER_REASON,
  SENSITIVE_REQUEST_STATUS_LABELS,
  type PricingSettings,
  type SensitiveRequestStatus,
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

export interface PriceChangeRequest {
  id: string;
  status: SensitiveRequestStatus;
  productId: string;
  productName: string;
  oldPriceXof: number;
  newPriceXof: number;
  variationPct: number;
  reason: string;
  requestedById: string;
  requestedByName: string;
  deviceName: string;
  requestedAt: string;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionComment: string | null;
}

interface PriceHistory {
  changes: {
    id: string;
    oldPriceXof: number;
    newPriceXof: number;
    reason: string;
    requestedByName: string;
    validatedByName: string | null;
    at: string;
  }[];
  pending: PriceChangeRequest | null;
}

const TONE: Record<SensitiveRequestStatus, 'amber' | 'green' | 'red'> = {
  pending: 'amber',
  approved: 'green',
  rejected: 'red',
};

const signedPct = (r: Pick<PriceChangeRequest, 'oldPriceXof' | 'newPriceXof' | 'variationPct'>) =>
  `${r.newPriceXof > r.oldPriceXof ? '+' : '−'}${r.variationPct} %`;

/**
 * Changements de prix en attente (S9, ADR-0019) : au-delà du seuil de variation, l'ancien prix
 * reste en vigueur jusqu'à la validation d'une autre personne habilitée.
 */
export function PriceChangesSection({ status }: { status: SensitiveRequestStatus | 'all' }) {
  const { me, can } = useSession();
  const [deciding, setDeciding] = useState<{
    request: PriceChangeRequest;
    decision: 'approve' | 'reject';
  } | null>(null);
  const list = useResource(
    () =>
      get<PriceChangeRequest[]>(
        `/pricing/price-changes${status === 'all' ? '' : `?status=${status}`}`,
      ),
    [status],
  );
  const mayValidate = can('discount_price', 'validate');

  return (
    <>
      <ErrorBox error={list.error} />
      {list.data?.length === 0 && (
        <Card className="p-6 text-center text-sm text-slate-500">
          {status === 'pending'
            ? 'Aucun changement de prix en attente.'
            : 'Aucun changement de prix.'}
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
                  <div className="font-semibold break-words">Prix · {r.productName}</div>
                  <div className="text-sm text-slate-500">
                    Demandé par {r.requestedByName} · {formatDate(r.requestedAt)}
                  </div>
                </div>
                <span className="shrink-0">
                  <Badge tone={TONE[r.status]}>{SENSITIVE_REQUEST_STATUS_LABELS[r.status]}</Badge>
                </span>
              </div>
              <p className="text-lg">
                {formatXof(r.oldPriceXof)} → <strong>{formatXof(r.newPriceXof)}</strong>{' '}
                <span className="text-sm text-slate-500">({signedPct(r)})</span>
              </p>
              <p className="text-sm break-words">
                <span className="text-slate-500">Motif :</span> {r.reason}
              </p>
              {r.decidedByName && (
                <p className="text-sm break-words text-slate-600">
                  {r.status === 'rejected' ? 'Refusé' : 'Validé'} par {r.decidedByName}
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
        <PriceDecisionModal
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

function PriceDecisionModal({
  request,
  decision,
  onClose,
  onDone,
}: {
  request: PriceChangeRequest;
  decision: 'approve' | 'reject';
  onClose: () => void;
  onDone: () => void;
}) {
  const [comment, setComment] = useState('');
  const { busy, error, run } = useAction();
  const approve = decision === 'approve';
  return (
    <Modal
      title={approve ? 'Valider le nouveau prix' : 'Refuser le nouveau prix'}
      onClose={onClose}
    >
      <p className="text-sm text-slate-600">
        {request.productName} : {formatXof(request.oldPriceXof)} → {formatXof(request.newPriceXof)}{' '}
        ({signedPct(request)}), demandé par {request.requestedByName}.
        {approve && ' Le nouveau prix s’applique aussitôt à toutes les caisses.'}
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
              post(`/pricing/price-changes/${request.id}/decision`, {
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

/** Réglages de l'officine : seuils de remise, motifs, seuil de variation de prix. */
export function PricingSettingsCard() {
  const current = useResource(() => get<PricingSettings>('/pricing/settings'));
  const [aboveXof, setAboveXof] = useState('');
  const [abovePct, setAbovePct] = useState('');
  const [priceAbovePct, setPriceAbovePct] = useState('');
  const [reasons, setReasons] = useState('');
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => {
    if (!current.data) return;
    setAboveXof(String(current.data.discountAboveXof));
    setAbovePct(String(current.data.discountAbovePct));
    setPriceAbovePct(String(current.data.priceChangeAbovePct));
    setReasons(current.data.discountReasons.join('\n'));
  }, [current.data]);
  const digits = (set: (v: string) => void) => (e: { target: { value: string } }) => {
    setSaved(false);
    set(e.target.value.replace(/\D/g, ''));
  };

  return (
    <Card className="mt-6 space-y-4 p-4">
      <div>
        <h2 className="font-semibold">Règles des remises et des prix</h2>
        <p className="text-sm text-slate-500">
          Au-delà d’un des deux seuils, une remise est validée sur place par une autre personne
          habilitée (identifiant et code). Un rôle peut fixer son propre seuil en F CFA. Le
          titulaire n’est jamais soumis aux seuils.
        </p>
      </div>
      <ErrorBox error={current.error} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Remise : seconde validation au-delà de (F CFA)">
          <input
            className={inputClass}
            inputMode="numeric"
            value={aboveXof}
            onChange={digits(setAboveXof)}
          />
        </Field>
        <Field label="… ou au-delà de (% du ticket)">
          <input
            className={inputClass}
            inputMode="numeric"
            value={abovePct}
            onChange={digits(setAbovePct)}
          />
        </Field>
        <Field label="Prix : seconde validation au-delà de (% de variation)">
          <input
            className={inputClass}
            inputMode="numeric"
            value={priceAbovePct}
            onChange={digits(setPriceAbovePct)}
          />
        </Field>
      </div>
      <Field
        label="Motifs de remise proposés"
        hint={`Un motif par ligne. « ${OTHER_REASON} » impose un commentaire.`}
      >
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
        <Button
          disabled={busy || !current.data}
          onClick={() =>
            void run(async () => {
              await post('/pricing/settings', {
                discountAboveXof: Number(aboveXof),
                discountAbovePct: Number(abovePct),
                priceChangeAbovePct: Number(priceAbovePct),
                discountReasons: reasons
                  .split('\n')
                  .map((r) => r.trim())
                  .filter(Boolean),
              });
              setSaved(true);
              current.reload();
            })
          }
        >
          Enregistrer les règles des remises et des prix
        </Button>
      </div>
    </Card>
  );
}

/** Fiche produit : prix en attente de validation et historique des prix. */
export function ProductPrices({ productId, version }: { productId: string; version: number }) {
  const prices = useResource(
    () => get<PriceHistory>(`/pricing/products/${productId}/prices`),
    [productId, version],
  );
  const h = prices.data;
  return (
    <>
      <ErrorBox error={prices.error} />
      {h?.pending && (
        <p
          className="mb-4 rounded-md bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200"
          aria-label="Prix en attente"
        >
          Nouveau prix de {formatXof(h.pending.newPriceXof)} demandé par {h.pending.requestedByName}{' '}
          : en attente de validation. L’ancien prix reste appliqué en caisse.
        </p>
      )}
      <h2 className="mt-6 mb-2 font-semibold">Historique des prix</h2>
      {h && h.changes.length === 0 ? (
        <p className="text-sm text-slate-500">Aucun changement de prix.</p>
      ) : (
        <ol className="space-y-2 text-sm">
          {h?.changes.map((c) => (
            <li key={c.id} className="rounded-md bg-white p-3 ring-1 ring-slate-200">
              <div>
                {formatXof(c.oldPriceXof)} → <strong>{formatXof(c.newPriceXof)}</strong> ·{' '}
                {formatDate(c.at)}
              </div>
              <div className="text-slate-500">
                Par {c.requestedByName}
                {c.validatedByName ? `, validé par ${c.validatedByName}` : ''} — « {c.reason} »
              </div>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
