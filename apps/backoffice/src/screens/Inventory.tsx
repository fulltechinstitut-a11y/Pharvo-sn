import {
  INVENTORY_STATUS_LABELS,
  NO_LOCATION,
  NO_LOCATION_LABEL,
  WHOLE_PHARMACY_LABEL,
  type InventoryCampaignView,
  type InventoryReview,
  type InventorySheetLine,
  type InventoryStatus,
} from '@pharvo/domain';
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
  formatDay,
  formatXof,
  inputClass,
  Modal,
  Notice,
  PageHeader,
  ReasonModal,
  Table,
  useAction,
  useResource,
} from '../ui';

const STATUS_TONE: Record<InventoryStatus, 'amber' | 'green' | 'slate'> = {
  open: 'amber',
  validated: 'green',
  cancelled: 'slate',
};

const locationText = (l: string | null) => (l ? l : NO_LOCATION_LABEL);

type View = { kind: 'list' } | { kind: 'count' | 'review'; id: string };

/**
 * Inventaire avec gel de zone (S12, ADR-0028) : ouverture d'une zone (emplacements), comptage
 * aveugle, revue des écarts motivés et validation par une autre personne que les compteurs.
 */
export function InventoryScreen() {
  const { me, can } = useSession();
  const mayValidate = me.isOwner || can('stock', 'validate');
  const mayCount = me.isOwner || can('stock', 'create');
  const [view, setView] = useState<View>({ kind: 'list' });
  const [opening, setOpening] = useState(false);
  const list = useResource(() => get<InventoryCampaignView[]>('/inventories'), [view.kind]);

  if (view.kind === 'count') {
    return <CountSheet id={view.id} onBack={() => setView({ kind: 'list' })} />;
  }
  if (view.kind === 'review') {
    return <Review id={view.id} onBack={() => setView({ kind: 'list' })} />;
  }

  return (
    <>
      <PageHeader
        title="Inventaire"
        subtitle="Pendant un inventaire, la zone est gelée : seules les ventes continuent. Le comptage est aveugle ; les écarts sont motivés puis validés par une autre personne que les compteurs."
        actions={
          mayValidate && <Button onClick={() => setOpening(true)}>Ouvrir un inventaire</Button>
        }
      />
      <ErrorBox error={list.error} />
      <Card>
        <Table
          head={['Inventaire', 'Zone', 'État', 'Ouvert', 'Comptés', '']}
          empty="Aucun inventaire pour l’instant."
        >
          {(list.data ?? []).map((c) => (
            <tr key={c.id}>
              <td className="px-4 py-2 font-medium">{c.label}</td>
              <td className="px-4 py-2">{c.zoneLabel}</td>
              <td className="px-4 py-2">
                <Badge tone={STATUS_TONE[c.status]}>{INVENTORY_STATUS_LABELS[c.status]}</Badge>
              </td>
              <td className="px-4 py-2 text-slate-600">
                {formatDate(c.openedAt)} · {c.openedByName}
              </td>
              <td className="px-4 py-2">
                {c.counted} / {c.lots} lot(s)
              </td>
              <td className="space-x-2 px-4 py-2 text-right">
                {c.status === 'open' && mayCount && (
                  <Button variant="secondary" onClick={() => setView({ kind: 'count', id: c.id })}>
                    Compter
                  </Button>
                )}
                {mayValidate && (
                  <Button variant="secondary" onClick={() => setView({ kind: 'review', id: c.id })}>
                    {c.status === 'open' ? 'Revoir et valider' : 'Voir'}
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </Table>
      </Card>
      {opening && (
        <OpenModal
          onClose={() => setOpening(false)}
          onOpened={(c) => {
            setOpening(false);
            setView({ kind: 'count', id: c.id });
          }}
        />
      )}
    </>
  );
}

function OpenModal({
  onClose,
  onOpened,
}: {
  onClose: () => void;
  onOpened: (c: InventoryCampaignView) => void;
}) {
  const locations = useResource(
    () => get<{ location: string; products: number }[]>('/inventories/locations'),
    [],
  );
  const [label, setLabel] = useState('');
  const [whole, setWhole] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const { busy, error, setError, run } = useAction();
  const toggle = (l: string) =>
    setPicked((p) => (p.includes(l) ? p.filter((x) => x !== l) : [...p, l]));
  const submit = () => {
    if (!whole && picked.length === 0) {
      setError('Choisissez au moins un emplacement, ou toute l’officine.');
      return;
    }
    void run(async () =>
      onOpened(
        await post<InventoryCampaignView>('/inventories', {
          label: label.trim(),
          locations: whole ? null : picked,
        }),
      ),
    );
  };
  return (
    <Modal title="Ouvrir un inventaire" onClose={onClose}>
      <Field label="Nom" hint="Ex. Rayon A — décembre">
        <input className={inputClass} value={label} onChange={(e) => setLabel(e.target.value)} />
      </Field>
      <fieldset className="space-y-2 text-sm">
        <legend className="mb-1 font-medium text-slate-700">Zone à compter</legend>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={whole} onChange={(e) => setWhole(e.target.checked)} />
          {WHOLE_PHARMACY_LABEL}
        </label>
        {!whole &&
          (locations.data ?? []).map((l) => (
            <label key={l.location || '-'} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={picked.includes(l.location)}
                onChange={() => toggle(l.location)}
              />
              {l.location === NO_LOCATION ? NO_LOCATION_LABEL : l.location}
              <span className="text-xs text-slate-500">({l.products} produit(s))</span>
            </label>
          ))}
      </fieldset>
      <Notice>
        Dès l’ouverture, réceptions, casse, retraits de lots périmés et régularisations sont bloqués
        sur les produits de la zone, jusqu’à la validation ou l’abandon.
      </Notice>
      <ErrorBox error={error || locations.error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Annuler
        </Button>
        <Button disabled={busy || label.trim().length < 2} onClick={submit}>
          Ouvrir et geler la zone
        </Button>
      </div>
    </Modal>
  );
}

function CountSheet({ id, onBack }: { id: string; onBack: () => void }) {
  const sheet = useResource(
    () =>
      get<{ campaign: InventoryCampaignView; lines: InventorySheetLine[] }>(
        `/inventories/${id}/sheet`,
      ),
    [id],
  );
  const [filter, setFilter] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<Record<string, InventorySheetLine>>({});
  const { busy, error, run } = useAction();
  const c = sheet.data?.campaign;
  const lines = (sheet.data?.lines ?? [])
    .map((l) => saved[l.lotId] ?? l)
    .filter((l) =>
      `${l.productName} ${l.lotNumber} ${l.location ?? ''}`
        .toLowerCase()
        .includes(filter.trim().toLowerCase()),
    );
  const save = (lotId: string) => {
    const quantity = Number(values[lotId]);
    void run(async () => {
      const line = await post<InventorySheetLine>(`/inventories/${id}/counts`, {
        lotId,
        quantity,
      });
      setSaved((s) => ({ ...s, [lotId]: line }));
      setValues((v) => ({ ...v, [lotId]: '' }));
    });
  };
  return (
    <>
      <PageHeader
        title={c ? `Comptage — ${c.label}` : 'Comptage'}
        subtitle={
          c
            ? `${c.zoneLabel}. Comptez ce qui est physiquement présent, lot par lot. Un nouveau comptage remplace le précédent.`
            : undefined
        }
        actions={
          <Button variant="secondary" onClick={onBack}>
            Retour
          </Button>
        }
      />
      <ErrorBox error={sheet.error || error} />
      {c && c.status !== 'open' && <Notice>Cet inventaire est clôturé.</Notice>}
      <div className="mb-3 max-w-sm">
        <input
          className={inputClass}
          placeholder="Filtrer : produit, lot, emplacement"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>
      <Card>
        <Table
          head={['Produit', 'Emplacement', 'Lot', 'Péremption', 'Compté', 'Quantité']}
          empty="Aucun lot dans cette zone."
        >
          {lines.map((l) => (
            <tr key={l.lotId}>
              <td className="px-4 py-2">
                <div className="font-medium">{l.productName}</div>
                <div className="text-xs text-slate-500">{l.presentation ?? ''}</div>
              </td>
              <td className="px-4 py-2">{locationText(l.location)}</td>
              <td className="px-4 py-2">{l.lotNumber}</td>
              <td className="px-4 py-2">{formatDay(l.expiresOn)}</td>
              <td className="px-4 py-2">
                {l.countedQty === null ? (
                  <span className="text-slate-400">—</span>
                ) : (
                  <span title={`${l.countedByName ?? ''}, ${formatDate(l.countedAt)}`}>
                    {l.countedQty}
                  </span>
                )}
              </td>
              <td className="px-4 py-2">
                <div className="flex gap-2">
                  <input
                    className={`${inputClass} w-24`}
                    inputMode="numeric"
                    aria-label={`Quantité comptée ${l.productName} lot ${l.lotNumber}`}
                    value={values[l.lotId] ?? ''}
                    disabled={c?.status !== 'open'}
                    onChange={(e) => setValues((v) => ({ ...v, [l.lotId]: e.target.value }))}
                  />
                  <Button
                    variant="secondary"
                    disabled={busy || c?.status !== 'open' || !/^\d+$/.test(values[l.lotId] ?? '')}
                    onClick={() => save(l.lotId)}
                  >
                    Enregistrer
                  </Button>
                </div>
              </td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}

function Review({ id, onBack }: { id: string; onBack: () => void }) {
  const review = useResource(() => get<InventoryReview>(`/inventories/${id}/review`), [id]);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [comment, setComment] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const { busy, error, run } = useAction();
  const r = review.data;
  const c = r?.campaign;
  const open = c?.status === 'open';
  const gaps = (r?.lines ?? []).filter((l) => l.gap !== null && l.gap !== 0);
  const validate = () =>
    void run(async () => {
      await post(`/inventories/${id}/validate`, {
        reasons: gaps
          .filter((l) => reasons[l.lotId]?.trim())
          .map((l) => ({ lotId: l.lotId, reason: reasons[l.lotId]!.trim() })),
        comment: comment.trim() || null,
      });
      review.reload();
    });
  return (
    <>
      <PageHeader
        title={c ? `Revue — ${c.label}` : 'Revue'}
        subtitle={
          c
            ? `${c.zoneLabel} · ${INVENTORY_STATUS_LABELS[c.status]}${c.closedByName ? ` par ${c.closedByName}, ${formatDate(c.closedAt)}` : ''}`
            : undefined
        }
        actions={
          <Button variant="secondary" onClick={onBack}>
            Retour
          </Button>
        }
      />
      <ErrorBox error={review.error || error} />
      {r && (
        <div className="space-y-4">
          {open && r.missing > 0 && (
            <Notice>
              {r.missing} lot(s) en stock ne sont pas encore comptés : la validation attend la fin
              du comptage.
            </Notice>
          )}
          {c?.comment && <Notice>{c.comment}</Notice>}
          <p className="text-sm text-slate-600">
            {gaps.length} écart(s), valeur {formatXof(r.gapValueXof)} (prix de vente). L’écart se
            mesure sur le stock théorique au moment du comptage : les ventes faites depuis ne le
            faussent pas.
          </p>
          <Card>
            <Table
              head={['Produit', 'Lot', 'Théorique', 'Compté', 'Écart', 'Motif']}
              empty="Aucun lot dans cette zone."
            >
              {r.lines.map((l) => (
                <tr key={l.lotId}>
                  <td className="px-4 py-2">
                    <div className="font-medium">{l.productName}</div>
                    <div className="text-xs text-slate-500">{locationText(l.location)}</div>
                  </td>
                  <td className="px-4 py-2">
                    {l.lotNumber}
                    <div className="text-xs text-slate-500">{formatDay(l.expiresOn)}</div>
                  </td>
                  <td className="px-4 py-2">{l.theoreticalQty ?? l.currentQty}</td>
                  <td className="px-4 py-2">
                    {l.countedQty ?? <span className="text-slate-400">non compté</span>}
                    {l.countedByName && (
                      <div className="text-xs text-slate-500">{l.countedByName}</div>
                    )}
                  </td>
                  <td
                    className={`px-4 py-2 font-medium ${l.gap ? (l.gap < 0 ? 'text-red-700' : 'text-amber-700') : ''}`}
                  >
                    {l.gap === null ? '—' : l.gap > 0 ? `+${l.gap}` : l.gap}
                    {l.applied !== null && l.gap !== null && l.applied !== l.gap && (
                      <div className="text-xs text-slate-500">régularisé : {l.applied}</div>
                    )}
                  </td>
                  <td className="px-4 py-2">
                    {l.gap ? (
                      open ? (
                        <input
                          className={inputClass}
                          aria-label={`Motif de l’écart ${l.productName} lot ${l.lotNumber}`}
                          value={reasons[l.lotId] ?? ''}
                          onChange={(e) => setReasons((s) => ({ ...s, [l.lotId]: e.target.value }))}
                        />
                      ) : (
                        l.reason
                      )
                    ) : null}
                  </td>
                </tr>
              ))}
            </Table>
          </Card>
          {open && (
            <Card className="space-y-3 p-4">
              <Field label="Commentaire (facultatif)">
                <input
                  className={inputClass}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                />
              </Field>
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="secondary" onClick={() => setCancelling(true)}>
                  Abandonner l’inventaire
                </Button>
                <Button disabled={busy || r.missing > 0} onClick={validate}>
                  Valider et régulariser
                </Button>
              </div>
              <p className="text-xs text-slate-500">
                Une personne qui a compté dans cet inventaire ne peut pas le valider.
              </p>
            </Card>
          )}
        </div>
      )}
      {cancelling && (
        <ReasonModal
          title="Abandonner l’inventaire"
          description="Aucun stock ne bouge ; la zone est dégelée."
          confirmLabel="Abandonner"
          danger
          onClose={() => setCancelling(false)}
          onConfirm={async (reason) => {
            await post(`/inventories/${id}/cancel`, { reason });
            setCancelling(false);
            review.reload();
          }}
        />
      )}
    </>
  );
}
