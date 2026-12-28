import { positionLabel, type AisleOverview } from '@pharvo/domain';
import { useState } from 'react';
import { get, post } from '../api';
import { useSession } from '../session';
import type { Aisle, Product } from '../types';
import {
  Badge,
  Button,
  Card,
  ErrorBox,
  Field,
  formatDay,
  inputClass,
  Modal,
  Notice,
  PageHeader,
  Table,
  titleShape,
  titleTone,
  useAction,
  useResource,
} from '../ui';

/**
 * Rayons (ADR-0031) : organisation physique des produits, facultative.
 * Rayon → Étagère → Niveau → Emplacement. Un rayon ne modifie jamais le stock : les quantités
 * restent calculées à partir des mouvements ; ranger un produit n'écrit aucun mouvement.
 */
export function AislesScreen() {
  const { can } = useSession();
  const canConfigure = can('stock', 'configure');
  const aisles = useResource(() => get<Aisle[]>('/catalog/aisles'));
  const overview = useResource(() => get<AisleOverview[]>('/catalog/aisles/overview'));
  const [editing, setEditing] = useState<Aisle | 'new' | null>(null);
  const [viewing, setViewing] = useState<AisleOverview | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const { busy, error, run } = useAction();

  const reload = () => {
    aisles.reload();
    overview.reload();
  };
  // Couleur fixe par rayon : elle ne change pas quand on affiche les rayons désactivés.
  const tones = new Map((overview.data ?? []).map((o, i) => [o.aisleId, titleTone(i)]));
  const toneOf = (o: AisleOverview) => tones.get(o.aisleId) ?? titleTone(0);
  const byId = new Map((aisles.data ?? []).map((a) => [a.id, a]));
  const rows = (overview.data ?? []).filter(
    (o) => showArchived || o.status !== 'archived' || o.aisleId === null,
  );
  const active = (overview.data ?? []).filter((o) => o.aisleId && o.status === 'active');
  const totals = rows.reduce(
    (t, o) => ({
      products: t.products + o.products,
      outOfStock: t.outOfStock + o.outOfStock,
      belowThreshold: t.belowThreshold + o.belowThreshold,
      expiringSoon: t.expiringSoon + o.expiringSoon,
    }),
    { products: 0, outOfStock: 0, belowThreshold: 0, expiringSoon: 0 },
  );

  return (
    <>
      <PageHeader
        title="Rayons"
        subtitle="Organisez physiquement vos produits : rayon, puis étagère, niveau et emplacement si besoin. Ranger un produit ne modifie jamais son stock."
        actions={canConfigure && <Button onClick={() => setEditing('new')}>Nouveau rayon</Button>}
      />
      <ErrorBox error={overview.error ?? aisles.error ?? error} />

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi index={0} label="Rayons actifs" value={active.length} />
        <Kpi index={1} label="Produits en rupture" value={totals.outOfStock} tone="red" />
        <Kpi index={2} label="Sous le seuil d’alerte" value={totals.belowThreshold} tone="amber" />
        <Kpi index={3} label="Péremption proche" value={totals.expiringSoon} tone="amber" />
      </div>

      {overview.data && overview.data.length === 0 && (
        <Notice>
          Aucun rayon pour l’instant. Les rayons sont facultatifs : créez-en un (ex. « Parapharmacie
          », « Pédiatrie », « Premiers soins ») puis choisissez-le dans la fiche de chaque produit.
        </Notice>
      )}

      <div className="mb-3 flex justify-end">
        <label className="flex items-center gap-2 text-xs text-slate-600">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(e) => setShowArchived(e.target.checked)}
          />
          Afficher les rayons désactivés
        </label>
      </div>

      {/* Téléphone : cartes. Tablette et ordinateur : tableau. */}
      <div className="space-y-2 md:hidden">
        {rows.map((o) => {
          const a = o.aisleId ? byId.get(o.aisleId) : undefined;
          return (
            <Card key={o.aisleId ?? 'none'} className={`border-t-4 p-3 ${toneOf(o).edge}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className={`-ml-3 w-fit pl-3 ${titleShape} ${toneOf(o).title}`}>{o.name}</h2>
                  {o.status === 'archived' && <Badge>Désactivé</Badge>}
                  {a?.placement && <div className="mt-1 text-xs text-slate-500">{a.placement}</div>}
                </div>
                <span className="shrink-0 pt-1.5 text-sm text-slate-600">
                  {o.products} produit{o.products > 1 ? 's' : ''}
                </span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1">
                <Counters o={o} />
              </div>
              <div className="mt-2 flex flex-wrap gap-1">
                <Button variant="secondary" onClick={() => setViewing(o)}>
                  Voir les produits
                </Button>
                {canConfigure && a && (
                  <AisleActions a={a} busy={busy} run={run} onEdit={setEditing} onDone={reload} />
                )}
              </div>
            </Card>
          );
        })}
      </div>

      <Card className="hidden md:block">
        <Table
          head={['Rayon', 'Produits', 'Rupture', 'Sous seuil', 'Péremption proche', '']}
          empty={overview.data ? 'Aucun rayon' : 'Chargement…'}
        >
          {rows.map((o) => {
            const a = o.aisleId ? byId.get(o.aisleId) : undefined;
            return (
              <tr key={o.aisleId ?? 'none'} className="align-top">
                <td className="min-w-[14rem] py-3 pr-4">
                  <div className="flex items-center gap-2">
                    <span className={`pl-4 ${titleShape} ${toneOf(o).title}`}>{o.name}</span>
                    {o.status === 'archived' && <Badge>Désactivé</Badge>}
                  </div>
                  <div className="mt-1 pl-4 text-xs text-slate-500">
                    {o.aisleId === null
                      ? 'Produits rangés sans rayon'
                      : [a?.placement, a?.description].filter(Boolean).join(' · ')}
                  </div>
                </td>
                <td className="px-4 py-3 font-medium">{o.products}</td>
                <td className="px-4 py-3">
                  <Count n={o.outOfStock} tone="red" />
                </td>
                <td className="px-4 py-3">
                  <Count n={o.belowThreshold} tone="amber" />
                </td>
                <td className="px-4 py-3">
                  <Count n={o.expiringSoon} tone="amber" />
                  {o.expired > 0 && (
                    <span className="ml-1">
                      <Badge tone="red">{o.expired} périmé(s)</Badge>
                    </span>
                  )}
                </td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap justify-end gap-1">
                    <Button variant="ghost" onClick={() => setViewing(o)}>
                      Produits
                    </Button>
                    {canConfigure && a && (
                      <AisleActions
                        a={a}
                        busy={busy}
                        run={run}
                        onEdit={setEditing}
                        onDone={reload}
                      />
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </Table>
      </Card>
      {overview.data && (
        <p className="mt-2 text-xs text-slate-500">
          {totals.products} produit{totals.products > 1 ? 's' : ''} actif
          {totals.products > 1 ? 's' : ''}. Rupture : stock vendable nul. Sous seuil : stock
          vendable positif, inférieur ou égal au stock minimum. Calculé à partir des mouvements de
          stock.
        </p>
      )}

      {editing && (
        <AisleFormModal
          aisle={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
      {viewing && <AisleProductsModal row={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}

function Kpi({
  index,
  label,
  value,
  tone = 'slate',
}: {
  index: number;
  label: string;
  value: number;
  tone?: 'slate' | 'red' | 'amber';
}) {
  const color =
    value === 0 || tone === 'slate'
      ? 'text-slate-900'
      : tone === 'red'
        ? 'text-red-700'
        : 'text-amber-700';
  return (
    <Card className={`border-t-4 p-3 sm:p-4 ${titleTone(index).edge}`}>
      <h2
        className={`-ml-3 w-fit pl-3 text-xs sm:-ml-4 sm:pl-4 sm:text-sm ${titleShape} ${titleTone(index).title}`}
      >
        {label}
      </h2>
      <div className={`mt-1 text-2xl font-semibold ${color}`}>{value}</div>
    </Card>
  );
}

function Count({ n, tone }: { n: number; tone: 'red' | 'amber' }) {
  return n === 0 ? <span className="text-slate-400">0</span> : <Badge tone={tone}>{n}</Badge>;
}

function Counters({ o }: { o: AisleOverview }) {
  return (
    <>
      {o.outOfStock > 0 && <Badge tone="red">{o.outOfStock} en rupture</Badge>}
      {o.belowThreshold > 0 && <Badge tone="amber">{o.belowThreshold} sous le seuil</Badge>}
      {o.expiringSoon > 0 && <Badge tone="amber">{o.expiringSoon} péremption proche</Badge>}
      {o.expired > 0 && <Badge tone="red">{o.expired} lot(s) périmé(s)</Badge>}
      {o.outOfStock + o.belowThreshold + o.expiringSoon + o.expired === 0 && (
        <Badge tone="teal">Aucune alerte</Badge>
      )}
    </>
  );
}

function AisleActions({
  a,
  busy,
  run,
  onEdit,
  onDone,
}: {
  a: Aisle;
  busy: boolean;
  run: ReturnType<typeof useAction>['run'];
  onEdit: (a: Aisle) => void;
  onDone: () => void;
}) {
  const archived = a.status === 'archived';
  return (
    <>
      <Button variant="ghost" onClick={() => onEdit(a)}>
        Modifier
      </Button>
      <Button
        variant="ghost"
        disabled={busy}
        title={
          archived
            ? ''
            : 'Le rayon ne sera plus proposé ; ses produits et son historique sont conservés.'
        }
        onClick={() =>
          void run(() =>
            post(`/catalog/aisles/${a.id}/status`, { status: archived ? 'active' : 'archived' }),
          ).then((ok) => ok && onDone())
        }
      >
        {archived ? 'Réactiver' : 'Désactiver'}
      </Button>
    </>
  );
}

function AisleFormModal({
  aisle,
  onClose,
  onSaved,
}: {
  aisle?: Aisle;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(aisle?.name ?? '');
  const [description, setDescription] = useState(aisle?.description ?? '');
  const [placement, setPlacement] = useState(aisle?.placement ?? '');
  const { busy, error, run } = useAction();
  const renamed = aisle !== undefined && name.trim() !== aisle.name;

  return (
    <Modal title={aisle ? `Modifier « ${aisle.name} »` : 'Nouveau rayon'} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const body = { name, description: description || null, placement: placement || null };
          void run(() =>
            aisle ? post(`/catalog/aisles/${aisle.id}`, body) : post('/catalog/aisles', body),
          ).then((ok) => ok && onSaved());
        }}
      >
        <Field label="Nom du rayon" hint="Ex. Parapharmacie, Pédiatrie, Premiers soins, Hygiène.">
          <input
            className={inputClass}
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field
          label="Emplacement dans l’officine (facultatif)"
          hint="Ex. Salle de vente, mur gauche."
        >
          <input
            className={inputClass}
            maxLength={120}
            value={placement}
            onChange={(e) => setPlacement(e.target.value)}
          />
        </Field>
        <Field label="Description (facultatif)">
          <textarea
            className={inputClass}
            rows={2}
            maxLength={300}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>
        {renamed && (
          <Notice>
            Le nouveau nom devient l’emplacement de tous les produits du rayon (zone d’inventaire).
            Impossible pendant un inventaire en cours sur ce rayon.
          </Notice>
        )}
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" disabled={busy || !name.trim()}>
            {aisle ? 'Enregistrer' : 'Créer le rayon'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function AisleProductsModal({ row, onClose }: { row: AisleOverview; onClose: () => void }) {
  const products = useResource(
    () =>
      get<Product[]>(`/catalog/products?status=active&limit=500&aisleId=${row.aisleId ?? 'none'}`),
    [row.aisleId],
  );
  const list = products.data ?? [];
  return (
    <Modal title={`Produits — ${row.name}`} onClose={onClose} wide>
      <ErrorBox error={products.error} />
      <Table
        head={['Produit', 'Position', 'Stock vendable', 'Péremption la plus proche', '']}
        empty={products.data ? 'Aucun produit dans ce rayon' : 'Chargement…'}
      >
        {list.map((p) => (
          <tr key={p.id}>
            <td className="px-4 py-2">
              <div className="font-medium">{p.name}</div>
              <div className="text-xs text-slate-500">{p.presentation ?? ''}</div>
            </td>
            <td className="px-4 py-2 text-xs text-slate-600">
              {row.aisleId
                ? (positionLabel({ ...p, aisleName: null, location: null }) ?? '—')
                : (p.location ?? '—')}
            </td>
            <td className="px-4 py-2">
              <span className="font-medium">{p.stock.usable}</span>
              <span className="text-xs text-slate-400"> / min. {p.minStock}</span>
            </td>
            <td className="whitespace-nowrap px-4 py-2 text-slate-600">
              {formatDay(p.stock.nearestExpiry)}
            </td>
            <td className="px-4 py-2">
              <div className="flex flex-wrap justify-end gap-1">
                {p.stock.usable <= 0 && <Badge tone="red">Rupture</Badge>}
                {p.stock.usable > 0 && p.alerts.lowStock && (
                  <Badge tone="amber">Sous le seuil</Badge>
                )}
                {p.alerts.expiringSoon && <Badge tone="amber">Péremption proche</Badge>}
                {p.alerts.expired && <Badge tone="red">Lot périmé</Badge>}
              </div>
            </td>
          </tr>
        ))}
      </Table>
      <p className="text-xs text-slate-500">
        Pour ranger un produit, ouvrez sa fiche dans « Catalogue et lots », puis « Modifier ».
      </p>
    </Modal>
  );
}
