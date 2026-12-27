import {
  dakarToday,
  MANUAL_MOVEMENT_TYPES,
  MOVEMENT_RULES,
  positionLabel,
  type MovementType,
} from '@pharvo/domain';
import { useEffect, useState } from 'react';
import { get, post } from '../api';
import { useSession } from '../session';
import type { Aisle, Family, Lot, Product, ProductDetail, ProductHistoryEntry } from '../types';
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
import { ProductPrices } from './Pricing';
import { ExpiryBadge, movementLabel } from './stock-ui';

type Alert = '' | 'low' | 'over' | 'soon' | 'expired';
const ALERTS: { value: Alert; label: string }[] = [
  { value: '', label: 'Tous' },
  { value: 'low', label: 'Stock bas' },
  { value: 'over', label: 'Surstock' },
  { value: 'soon', label: 'Péremption proche' },
  { value: 'expired', label: 'Périmés' },
];

/** Catalogue (F-01) : liste des produits, puis fiche produit avec lots et historique (F-08). */
export function CatalogScreen() {
  const [openId, setOpenId] = useState<string | null>(null);
  if (openId) return <ProductScreen id={openId} onBack={() => setOpenId(null)} />;
  return <ProductList onOpen={setOpenId} />;
}

// --- Liste ---------------------------------------------------------------------------------

function ProductList({ onOpen }: { onOpen: (id: string) => void }) {
  const { can } = useSession();
  const canConfigure = can('stock', 'configure');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [familyId, setFamilyId] = useState('');
  const [aisleId, setAisleId] = useState('');
  const [alert, setAlert] = useState<Alert>('');
  const [archived, setArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const [managingFamilies, setManagingFamilies] = useState(false);

  // Recherche à la frappe, avec un court délai pour ne pas interroger l'API à chaque touche.
  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);

  const families = useResource(() => get<Family[]>('/catalog/families'));
  const aisles = useResource(() => get<Aisle[]>('/catalog/aisles'));
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (familyId) params.set('familyId', familyId);
  if (aisleId) params.set('aisleId', aisleId);
  if (alert) params.set('alert', alert);
  params.set('status', archived ? 'archived' : 'active');
  const query = params.toString();
  const products = useResource(() => get<Product[]>(`/catalog/products?${query}`), [query]);
  const list = products.data ?? [];

  return (
    <>
      <PageHeader
        title="Catalogue"
        subtitle="Produits, prix, codes-barres et lots. Le stock se lit ici ; il ne se saisit jamais directement : seuls des mouvements le modifient."
        actions={
          <>
            <Button variant="secondary" onClick={() => setManagingFamilies(true)}>
              Familles
            </Button>
            {canConfigure && <Button onClick={() => setCreating(true)}>Nouveau produit</Button>}
          </>
        }
      />

      <Card className="mb-4 space-y-3 p-3 sm:p-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_13rem_13rem]">
          <input
            type="search"
            className={inputClass}
            placeholder="Nom, présentation ou code-barres…"
            aria-label="Rechercher un produit"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            className={inputClass}
            aria-label="Famille"
            value={familyId}
            onChange={(e) => setFamilyId(e.target.value)}
          >
            <option value="">Toutes les familles</option>
            {(families.data ?? [])
              .filter((f) => f.status === 'active')
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
          </select>
          <select
            className={inputClass}
            aria-label="Rayon"
            value={aisleId}
            onChange={(e) => setAisleId(e.target.value)}
          >
            <option value="">Tous les rayons</option>
            <option value="none">Sans rayon</option>
            {(aisles.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
                {a.status === 'archived' ? ' (désactivé)' : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {ALERTS.map((a) => (
            <button
              key={a.value}
              type="button"
              aria-pressed={alert === a.value}
              onClick={() => setAlert(a.value)}
              className={`rounded-full px-3 py-1 text-xs font-medium ring-1 ${
                alert === a.value
                  ? 'bg-pharvo-600 text-white ring-pharvo-600'
                  : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50'
              }`}
            >
              {a.label}
            </button>
          ))}
          <label className="ml-auto flex items-center gap-2 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={archived}
              onChange={(e) => setArchived(e.target.checked)}
            />
            Produits archivés
          </label>
        </div>
      </Card>

      <ErrorBox error={products.error} />

      {/* Téléphone : cartes. Tablette et ordinateur : tableau. */}
      <div className="space-y-2 md:hidden">
        {products.data && list.length === 0 && (
          <p className="py-8 text-center text-sm text-slate-500">Aucun produit</p>
        )}
        {list.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => onOpen(p.id)}
            className="block w-full rounded-lg bg-white p-3 text-left shadow-sm ring-1 ring-slate-200 active:bg-slate-50"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate font-medium">{p.name}</div>
                <div className="truncate text-xs text-slate-500">
                  {[p.presentation, p.familyName, p.aisleName ?? p.location]
                    .filter(Boolean)
                    .join(' · ') || '—'}
                </div>
              </div>
              <div className="shrink-0 text-right text-sm font-medium">
                {formatXof(p.salePriceXof)}
              </div>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-600">
                Stock : <strong>{p.stock.usable}</strong>
              </span>
              <AlertBadges p={p} />
            </div>
          </button>
        ))}
      </div>

      <Card className="hidden md:block">
        <Table
          head={[
            'Produit',
            'Famille',
            'Rayon',
            'Prix',
            'Stock vendable',
            'Péremption la plus proche',
            '',
          ]}
          empty={products.data ? 'Aucun produit' : 'Chargement…'}
        >
          {list.map((p) => (
            <tr
              key={p.id}
              onClick={() => onOpen(p.id)}
              className="cursor-pointer hover:bg-slate-50"
            >
              <td className="min-w-[16rem] px-4 py-3">
                <div className="font-medium">{p.name}</div>
                <div className="text-xs text-slate-500">
                  {p.presentation ?? ''}
                  {p.barcodes[0] && <span className="ml-2 font-mono">{p.barcodes[0]}</span>}
                </div>
              </td>
              <td className="px-4 py-3 text-slate-600">{p.familyName ?? '—'}</td>
              <td className="px-4 py-3 text-slate-600">
                <div>{p.aisleName ?? p.location ?? '—'}</div>
                {p.aisleId && (p.shelf || p.shelfLevel || p.slot) && (
                  <div className="text-xs text-slate-400">
                    {[p.shelf, p.shelfLevel, p.slot].filter(Boolean).join(' / ')}
                  </div>
                )}
              </td>
              <td className="whitespace-nowrap px-4 py-3">{formatXof(p.salePriceXof)}</td>
              <td className="px-4 py-3">
                <span className="font-medium">{p.stock.usable}</span>
                <span className="text-xs text-slate-400">
                  {' '}
                  / min. {p.minStock}
                  {p.maxStock !== null && ` · max. ${p.maxStock}`}
                </span>
              </td>
              <td className="whitespace-nowrap px-4 py-3 text-slate-600">
                {formatDay(p.stock.nearestExpiry)}
              </td>
              <td className="px-4 py-3">
                <div className="flex flex-wrap justify-end gap-1">
                  <AlertBadges p={p} />
                </div>
              </td>
            </tr>
          ))}
        </Table>
      </Card>

      {creating && (
        <ProductFormModal
          families={families.data ?? []}
          onClose={() => setCreating(false)}
          onSaved={(p) => {
            setCreating(false);
            onOpen(p.id);
          }}
        />
      )}
      {managingFamilies && (
        <FamiliesModal
          families={families.data ?? []}
          canConfigure={canConfigure}
          onChanged={families.reload}
          onClose={() => setManagingFamilies(false)}
        />
      )}
    </>
  );
}

function AlertBadges({ p }: { p: Product }) {
  return (
    <>
      {p.status === 'archived' && <Badge>Archivé</Badge>}
      {p.alerts.expired && <Badge tone="red">Lot périmé</Badge>}
      {p.alerts.expiringSoon && <Badge tone="amber">Péremption proche</Badge>}
      {p.alerts.lowStock && <Badge tone="amber">Stock bas</Badge>}
      {p.alerts.overStock && <Badge tone="teal">Surstock</Badge>}
    </>
  );
}

// --- Familles ------------------------------------------------------------------------------

function FamiliesModal({
  families,
  canConfigure,
  onChanged,
  onClose,
}: {
  families: Family[];
  canConfigure: boolean;
  onChanged: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const { busy, error, run } = useAction();
  const active = families.filter((f) => f.status === 'active');

  return (
    <Modal title="Familles de produits" onClose={onClose}>
      {canConfigure && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => post('/catalog/families', { name })).then((ok) => {
              if (ok) {
                setName('');
                onChanged();
              }
            });
          }}
        >
          <input
            className={inputClass}
            placeholder="Nouvelle famille (ex. Antalgiques)"
            aria-label="Nom de la nouvelle famille"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Button type="submit" disabled={busy || !name.trim()}>
            Ajouter
          </Button>
        </form>
      )}
      <ErrorBox error={error} />
      <ul className="divide-y divide-slate-100 rounded-md ring-1 ring-slate-200">
        {active.length === 0 && (
          <li className="px-3 py-4 text-center text-sm text-slate-500">Aucune famille</li>
        )}
        {active.map((f) => (
          <li key={f.id} className="flex items-center gap-2 px-3 py-2 text-sm">
            {editing?.id === f.id ? (
              <>
                <input
                  className={inputClass}
                  aria-label="Nouveau nom"
                  value={editing.name}
                  onChange={(e) => setEditing({ id: f.id, name: e.target.value })}
                />
                <Button
                  disabled={busy || !editing.name.trim()}
                  onClick={() =>
                    void run(() => post(`/catalog/families/${f.id}`, { name: editing.name })).then(
                      (ok) => {
                        if (ok) {
                          setEditing(null);
                          onChanged();
                        }
                      },
                    )
                  }
                >
                  OK
                </Button>
              </>
            ) : (
              <>
                <span className="flex-1">
                  {f.name}{' '}
                  <span className="text-xs text-slate-400">
                    ({f.productCount} produit{f.productCount > 1 ? 's' : ''})
                  </span>
                </span>
                {canConfigure && (
                  <>
                    <Button variant="ghost" onClick={() => setEditing({ id: f.id, name: f.name })}>
                      Renommer
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={busy || f.productCount > 0}
                      title={
                        f.productCount > 0 ? 'Des produits actifs utilisent cette famille' : ''
                      }
                      onClick={() =>
                        void run(() => post(`/catalog/families/${f.id}/archive`)).then(
                          (ok) => ok && onChanged(),
                        )
                      }
                    >
                      Archiver
                    </Button>
                  </>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
    </Modal>
  );
}

// --- Fiche produit (création / modification) -----------------------------------------------

function ProductFormModal({
  families,
  product,
  onClose,
  onSaved,
}: {
  families: Family[];
  product?: ProductDetail;
  onClose: () => void;
  onSaved: (p: ProductDetail) => void;
}) {
  const { can } = useSession();
  const [name, setName] = useState(product?.name ?? '');
  const [presentation, setPresentation] = useState(product?.presentation ?? '');
  const [location, setLocation] = useState(product?.location ?? '');
  const aisles = useResource(() => get<Aisle[]>('/catalog/aisles'), []);
  const [aisleId, setAisleId] = useState(product?.aisleId ?? '');
  const [shelf, setShelf] = useState(product?.shelf ?? '');
  const [shelfLevel, setShelfLevel] = useState(product?.shelfLevel ?? '');
  const [slot, setSlot] = useState(product?.slot ?? '');
  const knownLocations = useResource(
    () => get<{ location: string; products: number }[]>('/inventories/locations'),
    [],
  );
  const [familyId, setFamilyId] = useState(product?.familyId ?? '');
  const [price, setPrice] = useState(product ? String(product.salePriceXof) : '');
  const [minStock, setMinStock] = useState(product ? String(product.minStock) : '0');
  const [maxStock, setMaxStock] = useState(
    product?.maxStock !== null && product?.maxStock !== undefined ? String(product.maxStock) : '',
  );
  const [barcodes, setBarcodes] = useState(product?.barcodes.join(' ') ?? '');
  const [prescription, setPrescription] = useState(
    product?.regulatory.prescriptionRequired ?? false,
  );
  const [list, setList] = useState(product?.regulatory.list ?? '');
  const [notes, setNotes] = useState(product?.regulatory.notes ?? '');
  const [reason, setReason] = useState('');
  const { busy, error, setError, run } = useAction();

  const priceChanged = product !== undefined && Number(price) !== product.salePriceXof;
  const priceBlocked = priceChanged && !can('discount_price', 'validate');

  const submit = () => {
    const priceXof = Number(price);
    if (!Number.isSafeInteger(priceXof) || priceXof < 0) {
      setError('Le prix est un nombre entier de francs CFA, sans centimes.');
      return;
    }
    const body = {
      name: name.trim(),
      presentation: presentation.trim() || null,
      // Avec un rayon, l'API en recopie le nom comme emplacement (zone d'inventaire).
      location: aisleId ? null : location.trim() || null,
      aisleId: aisleId || null,
      shelf: aisleId ? shelf.trim() || null : null,
      shelfLevel: aisleId ? shelfLevel.trim() || null : null,
      slot: aisleId ? slot.trim() || null : null,
      familyId: familyId || null,
      salePriceXof: priceXof,
      minStock: Number(minStock) || 0,
      maxStock: maxStock ? Number(maxStock) : null,
      barcodes: barcodes.split(/[\s,;]+/).filter(Boolean),
      regulatory: {
        prescriptionRequired: prescription,
        list: list.trim() || null,
        notes: notes.trim() || null,
      },
    };
    void run(async () => {
      const saved = product
        ? await post<ProductDetail>(`/catalog/products/${product.id}`, {
            product: body,
            reason: reason.trim(),
          })
        : await post<ProductDetail>('/catalog/products', body);
      onSaved(saved);
    });
  };

  return (
    <Modal
      title={product ? `Modifier « ${product.name} »` : 'Nouveau produit'}
      onClose={onClose}
      wide
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nom">
          <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Présentation" hint="Ex. boîte de 16 comprimés 500 mg">
          <input
            className={inputClass}
            value={presentation}
            onChange={(e) => setPresentation(e.target.value)}
          />
        </Field>
        <Field
          label="Rayon"
          hint={
            aisleId
              ? 'Le rayon sert de zone d’inventaire. Changer de rayon ne modifie pas le stock.'
              : 'Facultatif. Gérez la liste dans le menu « Rayons ».'
          }
        >
          <select
            className={inputClass}
            value={aisleId}
            onChange={(e) => setAisleId(e.target.value)}
          >
            <option value="">Sans rayon</option>
            {(aisles.data ?? [])
              .filter((a) => a.status === 'active' || a.id === aisleId)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                  {a.status === 'archived' ? ' (désactivé)' : ''}
                </option>
              ))}
          </select>
        </Field>
        {!aisleId && (
          <Field
            label="Emplacement"
            hint="Sans rayon : réserve, comptoir… Sert de zone d’inventaire."
          >
            <input
              className={inputClass}
              value={location}
              list="product-locations"
              onChange={(e) => setLocation(e.target.value)}
            />
            <datalist id="product-locations">
              {(knownLocations.data ?? [])
                .filter((l) => l.location)
                .map((l) => (
                  <option key={l.location} value={l.location} />
                ))}
            </datalist>
          </Field>
        )}
        {aisleId && (
          <fieldset className="grid grid-cols-3 gap-2 sm:col-span-2">
            <legend className="mb-1 text-sm font-medium text-slate-700">
              Position dans le rayon (facultatif)
            </legend>
            <Field label="Étagère">
              <input
                className={inputClass}
                maxLength={20}
                placeholder="E02"
                value={shelf}
                onChange={(e) => setShelf(e.target.value)}
              />
            </Field>
            <Field label="Niveau">
              <input
                className={inputClass}
                maxLength={20}
                placeholder="N03"
                value={shelfLevel}
                onChange={(e) => setShelfLevel(e.target.value)}
              />
            </Field>
            <Field label="Emplacement">
              <input
                className={inputClass}
                maxLength={20}
                placeholder="P05"
                value={slot}
                onChange={(e) => setSlot(e.target.value)}
              />
            </Field>
          </fieldset>
        )}
        <Field label="Famille">
          <select
            className={inputClass}
            value={familyId}
            onChange={(e) => setFamilyId(e.target.value)}
          >
            <option value="">Sans famille</option>
            {families
              .filter((f) => f.status === 'active' || f.id === familyId)
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
          </select>
        </Field>
        <Field label="Prix de vente (F CFA)" hint="Nombre entier, sans centimes.">
          <input
            className={inputClass}
            inputMode="numeric"
            value={price}
            onChange={(e) => setPrice(e.target.value.replace(/[^\d]/g, ''))}
          />
        </Field>
        <Field label="Stock minimum" hint="En dessous, le produit passe en alerte « stock bas ».">
          <input
            className={inputClass}
            inputMode="numeric"
            value={minStock}
            onChange={(e) => setMinStock(e.target.value.replace(/[^\d]/g, ''))}
          />
        </Field>
        <Field
          label="Stock maximum (facultatif)"
          hint="Au-delà, le produit passe en alerte « surstock ». Vide : pas de plafond."
        >
          <input
            className={inputClass}
            inputMode="numeric"
            value={maxStock}
            onChange={(e) => setMaxStock(e.target.value.replace(/[^\d]/g, ''))}
          />
        </Field>
        <Field
          label="Codes-barres"
          hint="Séparés par un espace. Un code n'appartient qu'à un produit."
        >
          <input
            className={`${inputClass} font-mono`}
            value={barcodes}
            onChange={(e) => setBarcodes(e.target.value)}
          />
        </Field>
      </div>

      <fieldset className="space-y-3 rounded-md p-3 ring-1 ring-slate-200">
        <legend className="px-1 text-sm font-medium text-slate-700">
          Réglementation <Badge tone="amber">à valider par le pharmacien</Badge>
        </legend>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={prescription}
            onChange={(e) => setPrescription(e.target.checked)}
          />
          Ordonnance requise
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Liste">
            <input className={inputClass} value={list} onChange={(e) => setList(e.target.value)} />
          </Field>
          <Field label="Notes">
            <input
              className={inputClass}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </Field>
        </div>
        <p className="text-xs text-slate-500">
          Ces informations sont enregistrées et affichées ; elles ne bloquent encore aucune vente.
        </p>
      </fieldset>

      {product && (
        <Field label="Motif de la modification (obligatoire)" hint="Conservé dans le journal.">
          <textarea
            className={inputClass}
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
      )}
      {priceChanged && !priceBlocked && (
        <Notice>
          Au-delà du seuil de variation fixé par l’officine (10 % par défaut), le nouveau prix
          attendra la validation d’une autre personne habilitée ; l’ancien reste appliqué jusque-là.
        </Notice>
      )}
      {priceBlocked && (
        <Notice>
          Changer le prix demande la permission « Remises et prix : valider ». Demandez au titulaire
          ou au pharmacien.
        </Notice>
      )}
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Annuler
        </Button>
        <Button
          disabled={
            busy ||
            name.trim().length < 2 ||
            price === '' ||
            priceBlocked ||
            (product !== undefined && reason.trim().length < 3)
          }
          onClick={submit}
        >
          {product ? 'Enregistrer' : 'Créer le produit'}
        </Button>
      </div>
    </Modal>
  );
}

// --- Fiche produit (consultation) ----------------------------------------------------------

function ProductScreen({ id, onBack }: { id: string; onBack: () => void }) {
  const { can } = useSession();
  const product = useResource(() => get<ProductDetail>(`/catalog/products/${id}`), [id]);
  const history = useResource(
    () => get<ProductHistoryEntry[]>(`/catalog/products/${id}/history`),
    [id],
  );
  const families = useResource(() => get<Family[]>('/catalog/families'));
  const [modal, setModal] = useState<null | 'edit' | 'archive' | 'lot' | { movement: Lot | null }>(
    null,
  );
  const p = product.data;
  const reload = () => {
    product.reload();
    history.reload();
  };
  const canMove = MANUAL_MOVEMENT_TYPES.some((t) => can('stock', MOVEMENT_RULES[t].action));
  const active = p?.status === 'active';

  return (
    <>
      <button
        type="button"
        onClick={onBack}
        className="mb-3 text-sm font-medium text-pharvo-700 hover:underline"
      >
        ← Catalogue
      </button>
      <ErrorBox error={product.error} />
      {p && (
        <>
          <PageHeader
            title={p.name}
            subtitle={
              [p.presentation, p.familyName, positionLabel(p)].filter(Boolean).join(' · ') ||
              undefined
            }
            actions={
              active && (
                <>
                  {can('stock', 'create') && (
                    <Button onClick={() => setModal('lot')}>Nouveau lot</Button>
                  )}
                  {canMove && p.lots.length > 0 && (
                    <Button variant="secondary" onClick={() => setModal({ movement: null })}>
                      Mouvement
                    </Button>
                  )}
                  {can('stock', 'configure') && (
                    <>
                      <Button variant="secondary" onClick={() => setModal('edit')}>
                        Modifier
                      </Button>
                      <Button variant="ghost" onClick={() => setModal('archive')}>
                        Archiver
                      </Button>
                    </>
                  )}
                </>
              )
            }
          />

          <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Info label="Prix de vente" value={formatXof(p.salePriceXof)} />
            <Info
              label="Stock vendable"
              value={String(p.stock.usable)}
              tone={p.alerts.lowStock ? 'amber' : undefined}
              hint={`minimum ${p.minStock}${p.maxStock !== null ? ` · maximum ${p.maxStock}` : ''}${p.alerts.overStock ? ' · surstock' : ''}`}
            />
            <Info
              label="Dont bientôt périmé"
              value={String(p.stock.expiringSoon)}
              tone={p.stock.expiringSoon > 0 ? 'amber' : undefined}
            />
            <Info
              label="Périmé (à retirer)"
              value={String(p.stock.expired)}
              tone={p.stock.expired > 0 ? 'red' : undefined}
            />
          </div>

          <Card className="mb-4 grid gap-3 p-4 text-sm sm:grid-cols-2">
            <div>
              <div className="text-xs text-slate-500">Codes-barres</div>
              <div className="mt-1 flex flex-wrap gap-1 font-mono">
                {p.barcodes.length ? p.barcodes.map((b) => <Badge key={b}>{b}</Badge>) : '—'}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">
                Réglementation <span className="text-amber-700">(à valider)</span>
              </div>
              <div className="mt-1">
                {p.regulatory.prescriptionRequired ? 'Ordonnance requise' : 'Sans ordonnance'}
                {p.regulatory.list && ` · Liste ${p.regulatory.list}`}
                {p.regulatory.notes && (
                  <div className="text-xs text-slate-500">{p.regulatory.notes}</div>
                )}
              </div>
            </div>
            {p.status === 'archived' && (
              <div className="sm:col-span-2">
                <Badge>Produit archivé</Badge>
              </div>
            )}
          </Card>

          <ProductPrices productId={p.id} version={p.version} />

          <h2 className="mb-2 mt-6 font-semibold">Lots</h2>
          <LotsView
            lots={p.lots}
            onMove={canMove && active ? (lot) => setModal({ movement: lot }) : undefined}
          />

          <h2 className="mb-2 mt-6 font-semibold">Historique du produit</h2>
          <ErrorBox error={history.error} />
          <HistoryList entries={history.data ?? []} />

          {modal === 'edit' && (
            <ProductFormModal
              families={families.data ?? []}
              product={p}
              onClose={() => setModal(null)}
              onSaved={() => {
                setModal(null);
                reload();
              }}
            />
          )}
          {modal === 'archive' && (
            <ReasonModal
              title={`Archiver « ${p.name} »`}
              description="Le produit disparaît du catalogue actif et ses codes-barres sont libérés. Son historique reste consultable."
              confirmLabel="Archiver"
              danger
              onConfirm={(reason) => post(`/catalog/products/${p.id}/archive`, { reason })}
              onClose={() => {
                setModal(null);
                reload();
              }}
            />
          )}
          {modal === 'lot' && (
            <LotModal
              productId={p.id}
              onClose={() => setModal(null)}
              onSaved={() => {
                setModal(null);
                reload();
              }}
            />
          )}
          {modal !== null && typeof modal === 'object' && (
            <MovementModal
              lots={p.lots}
              initialLot={modal.movement}
              onClose={() => setModal(null)}
              onSaved={() => {
                setModal(null);
                reload();
              }}
            />
          )}
        </>
      )}
    </>
  );
}

function Info({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: 'amber' | 'red' | undefined;
}) {
  const color = tone === 'red' ? 'text-red-700' : tone === 'amber' ? 'text-amber-700' : '';
  return (
    <div className="rounded-lg bg-white p-3 shadow-sm ring-1 ring-slate-200 sm:p-4">
      <div className="text-xs text-slate-500">{label}</div>
      <div className={`mt-1 text-lg font-semibold sm:text-xl ${color}`}>{value}</div>
      {hint && <div className="text-xs text-slate-400">{hint}</div>}
    </div>
  );
}

function LotsView({ lots, onMove }: { lots: Lot[]; onMove?: ((lot: Lot) => void) | undefined }) {
  if (lots.length === 0)
    return (
      <Card className="p-6 text-center text-sm text-slate-500">
        Aucun lot. Créez le premier lot avec son numéro, sa date de péremption et la quantité
        présente en rayon.
      </Card>
    );
  return (
    <>
      <div className="space-y-2 md:hidden">
        {lots.map((l) => (
          <div key={l.id} className="rounded-lg bg-white p-3 shadow-sm ring-1 ring-slate-200">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono font-medium">{l.lotNumber}</span>
              <ExpiryBadge status={l.expiry} expiresOn={l.expiresOn} />
            </div>
            <div className="mt-1 flex items-center justify-between text-sm text-slate-600">
              <span>Exp. {formatDay(l.expiresOn)}</span>
              <span>
                Qté <strong className="text-slate-900">{l.quantity}</strong>
              </span>
            </div>
            {onMove && (
              <Button variant="ghost" className="mt-2 -ml-3" onClick={() => onMove(l)}>
                Mouvement sur ce lot
              </Button>
            )}
          </div>
        ))}
      </div>
      <Card className="hidden md:block">
        <Table head={['Lot', 'Péremption', 'Quantité', 'Achat', 'Fournisseur', '']}>
          {lots.map((l) => (
            <tr key={l.id} className={l.quantity === 0 ? 'text-slate-400' : ''}>
              <td className="px-4 py-3 font-mono font-medium">{l.lotNumber}</td>
              <td className="px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  {formatDay(l.expiresOn)}
                  <ExpiryBadge status={l.expiry} expiresOn={l.expiresOn} />
                </div>
              </td>
              <td className="px-4 py-3 font-medium">{l.quantity}</td>
              <td className="whitespace-nowrap px-4 py-3">{formatXof(l.purchasePriceXof)}</td>
              <td className="px-4 py-3 text-slate-600">{l.supplierName ?? '—'}</td>
              <td className="px-4 py-3 text-right">
                {onMove && (
                  <Button variant="ghost" onClick={() => onMove(l)}>
                    Mouvement
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}

// --- Lots et mouvements --------------------------------------------------------------------

function LotModal({
  productId,
  onClose,
  onSaved,
}: {
  productId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [lotNumber, setLotNumber] = useState('');
  const [expiresOn, setExpiresOn] = useState('');
  const [quantity, setQuantity] = useState('');
  const [purchase, setPurchase] = useState('');
  const [supplier, setSupplier] = useState('');
  const { busy, error, run } = useAction();
  const expired = expiresOn !== '' && expiresOn < dakarToday();

  return (
    <Modal title="Nouveau lot" onClose={onClose}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Numéro de lot">
          <input
            className={`${inputClass} font-mono`}
            value={lotNumber}
            onChange={(e) => setLotNumber(e.target.value)}
          />
        </Field>
        <Field label="Date de péremption">
          <input
            type="date"
            className={inputClass}
            value={expiresOn}
            onChange={(e) => setExpiresOn(e.target.value)}
          />
        </Field>
        <Field
          label="Quantité présente"
          hint="Reprise de stock initial. Laissez vide si le lot arrive par une réception."
        >
          <input
            className={inputClass}
            inputMode="numeric"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value.replace(/[^\d]/g, ''))}
          />
        </Field>
        <Field label="Prix d'achat unitaire (F CFA)">
          <input
            className={inputClass}
            inputMode="numeric"
            value={purchase}
            onChange={(e) => setPurchase(e.target.value.replace(/[^\d]/g, ''))}
          />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Fournisseur">
            <input
              className={inputClass}
              value={supplier}
              onChange={(e) => setSupplier(e.target.value)}
            />
          </Field>
        </div>
      </div>
      {expired && quantity !== '' && (
        <Notice>Ce lot est déjà périmé : aucune quantité ne peut y entrer.</Notice>
      )}
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Annuler
        </Button>
        <Button
          disabled={busy || !lotNumber.trim() || !expiresOn || (expired && quantity !== '')}
          onClick={() =>
            void run(async () => {
              await post('/stock/lots', {
                productId,
                lotNumber: lotNumber.trim(),
                expiresOn,
                purchasePriceXof: purchase === '' ? null : Number(purchase),
                supplierName: supplier.trim() || null,
                ...(quantity !== '' && Number(quantity) > 0
                  ? { openingQuantity: Number(quantity) }
                  : {}),
              });
              onSaved();
            })
          }
        >
          Créer le lot
        </Button>
      </div>
    </Modal>
  );
}

function MovementModal({
  lots,
  initialLot,
  onClose,
  onSaved,
}: {
  lots: Lot[];
  initialLot: Lot | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { can } = useSession();
  const types = MANUAL_MOVEMENT_TYPES.filter((t) => can('stock', MOVEMENT_RULES[t].action));
  const [type, setType] = useState<MovementType>(
    initialLot?.expiry === 'expired' && types.includes('expiry') ? 'expiry' : types[0]!,
  );
  const [lotId, setLotId] = useState(initialLot?.id ?? lots[0]?.id ?? '');
  const [qty, setQty] = useState('');
  const [sign, setSign] = useState<1 | -1>(1);
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState<number | null>(null);
  const { busy, error, run } = useAction();

  const rule = MOVEMENT_RULES[type];
  const direction = rule.direction === 'in' ? 1 : rule.direction === 'out' ? -1 : sign;
  const lot = lots.find((l) => l.id === lotId);
  const quantity = Number(qty) * direction;
  const tooMuch = lot !== undefined && direction < 0 && Number(qty) > lot.quantity;
  const expiredBlocked = lot?.expiry === 'expired' && !rule.allowedOnExpiredLot;
  const entryOnExpired = lot?.expiry === 'expired' && direction > 0;

  if (pending !== null) {
    return (
      <Modal title="Mouvement de stock" onClose={onSaved}>
        <p className="text-sm text-slate-700">
          Demande envoyée ({formatXof(pending)} au prix de vente). Une autre personne habilitée doit
          la valider dans « Validations en attente » : le stock ne change pas d’ici là.
        </p>
        <div className="flex justify-end">
          <Button onClick={onSaved}>Fermer</Button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Mouvement de stock" onClose={onClose}>
      <Field label="Type de mouvement">
        <select
          className={inputClass}
          value={type}
          onChange={(e) => setType(e.target.value as MovementType)}
        >
          {types.map((t) => (
            <option key={t} value={t}>
              {MOVEMENT_RULES[t].label}
            </option>
          ))}
        </select>
      </Field>
      <p className="-mt-2 text-xs text-slate-500">{rule.description}</p>
      <Field label="Lot">
        <select className={inputClass} value={lotId} onChange={(e) => setLotId(e.target.value)}>
          {lots.map((l) => (
            <option key={l.id} value={l.id}>
              {l.lotNumber} — exp. {formatDay(l.expiresOn)} — qté {l.quantity}
              {l.expiry === 'expired' ? ' (périmé)' : ''}
            </option>
          ))}
        </select>
      </Field>
      {rule.direction === 'both' && (
        <div className="flex gap-2" role="radiogroup" aria-label="Sens">
          {(
            [
              [1, 'Ajouter'],
              [-1, 'Retirer'],
            ] as const
          ).map(([s, label]) => (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={sign === s}
              onClick={() => setSign(s)}
              className={`flex-1 rounded-md px-3 py-2 text-sm font-medium ring-1 ${
                sign === s
                  ? 'bg-pharvo-600 text-white ring-pharvo-600'
                  : 'bg-white text-slate-700 ring-slate-300'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <Field label={direction > 0 ? 'Quantité à ajouter' : 'Quantité à retirer'}>
        <input
          className={inputClass}
          inputMode="numeric"
          value={qty}
          onChange={(e) => setQty(e.target.value.replace(/[^\d]/g, ''))}
        />
      </Field>
      {lot && qty !== '' && !tooMuch && (
        <p className="text-sm text-slate-600">
          Stock du lot après le mouvement : <strong>{lot.quantity + quantity}</strong>
        </p>
      )}
      {tooMuch && <Notice>Le lot ne contient que {lot?.quantity} unité(s).</Notice>}
      {(expiredBlocked || entryOnExpired) && (
        <Notice>Ce lot est périmé : seuls les retraits (péremption, casse) sont possibles.</Notice>
      )}
      <Field label={rule.reasonRequired ? 'Motif (obligatoire)' : 'Motif (facultatif)'}>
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
        <Button
          disabled={
            busy ||
            !lot ||
            !(Number(qty) > 0) ||
            tooMuch ||
            expiredBlocked ||
            entryOnExpired ||
            (rule.reasonRequired && reason.trim().length < 3)
          }
          onClick={() =>
            void run(async () => {
              const res = await post<{ pending?: true; amountXof?: number }>('/stock/movements', {
                type,
                reason: reason.trim() || null,
                lines: [{ lotId, quantity }],
              });
              if (res.pending) setPending(res.amountXof ?? 0);
              else onSaved();
            })
          }
        >
          Enregistrer
        </Button>
      </div>
    </Modal>
  );
}

// --- Historique (F-08) ---------------------------------------------------------------------

const FIELD_LABELS: Record<string, string> = {
  name: 'nom',
  presentation: 'présentation',
  location: 'emplacement',
  aisleId: 'rayon',
  shelf: 'étagère',
  shelfLevel: 'niveau',
  slot: 'emplacement dans le rayon',
  familyId: 'famille',
  salePriceXof: 'prix',
  minStock: 'stock minimum',
  maxStock: 'stock maximum',
  barcodes: 'codes-barres',
  regulatory: 'réglementation',
};

function describe(e: ProductHistoryEntry): { title: string; lines: string[] } {
  const d = e.detail as Record<string, unknown>;
  const before = (d.before ?? {}) as Record<string, unknown>;
  const after = (d.after ?? {}) as Record<string, unknown>;
  switch (e.type) {
    case 'catalog.product_created':
      return { title: 'Création de la fiche', lines: [] };
    case 'catalog.price_changed':
      return {
        title: 'Changement de prix',
        lines: [
          `${formatXof(before.salePriceXof as number)} → ${formatXof(after.salePriceXof as number)}`,
        ],
      };
    case 'catalog.product_updated': {
      const changed = Object.keys(FIELD_LABELS).filter(
        (k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]),
      );
      return {
        title: 'Modification de la fiche',
        lines: changed.length
          ? [`Modifié : ${changed.map((k) => FIELD_LABELS[k]).join(', ')}`]
          : [],
      };
    }
    case 'catalog.product_archived':
      return { title: 'Archivage du produit', lines: [] };
    case 'stock.lot_created':
      return {
        title: `Nouveau lot ${String(d.lotNumber)}`,
        lines: [`Péremption ${formatDay(d.expiresOn as string)}`],
      };
    case 'reception.validated': {
      const moves = (d.movements ?? []) as { lotNumber: string; quantity: number }[];
      return {
        title: `Réception fournisseur — bon ${String(d.deliveryRef)}`,
        lines: moves.map((m) => `Lot ${m.lotNumber} : +${m.quantity}`),
      };
    }
    case 'stock.supplier_return': {
      const moves = (d.movements ?? []) as { lotNumber: string; quantity: number }[];
      return {
        title: `Retour fournisseur${d.returnRef ? ` — ${String(d.returnRef)}` : ''}`,
        lines: moves.map((m) => `Lot ${m.lotNumber} : ${m.quantity}`),
      };
    }
    case 'stock.movement': {
      const moves = (d.movements ?? []) as { lotNumber: string; quantity: number }[];
      return {
        title: movementLabel(String(d.movementType)),
        lines: moves.map((m) => `Lot ${m.lotNumber} : ${m.quantity > 0 ? '+' : ''}${m.quantity}`),
      };
    }
    default:
      return { title: e.type, lines: [] };
  }
}

function HistoryList({ entries }: { entries: ProductHistoryEntry[] }) {
  if (entries.length === 0)
    return <Card className="p-6 text-center text-sm text-slate-500">Aucune opération</Card>;
  return (
    <Card>
      <ol className="divide-y divide-slate-100">
        {entries.map((e) => {
          const { title, lines } = describe(e);
          return (
            <li
              key={e.operationId}
              className="flex flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:gap-4"
            >
              <div className="shrink-0 text-xs text-slate-500 sm:w-36">{formatDate(e.at)}</div>
              <div className="min-w-0 flex-1">
                <div className="font-medium">{title}</div>
                {lines.map((l) => (
                  <div key={l} className="text-slate-600">
                    {l}
                  </div>
                ))}
                {e.reason && <div className="text-xs italic text-slate-500">« {e.reason} »</div>}
              </div>
              <div className="shrink-0 text-xs text-slate-500">{e.authorName}</div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}
