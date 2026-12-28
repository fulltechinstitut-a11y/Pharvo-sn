import {
  dakarToday,
  lineGaps,
  lineProblems,
  RECEPTION_STATUS_LABELS,
  receptionTotals,
  type ReceptionStatus,
} from '@pharvo/domain';
import { useEffect, useState } from 'react';
import { get, post } from '../api';
import { useSession } from '../session';
import type {
  Product,
  ProductDetail,
  ReceptionDetail,
  ReceptionSummary,
  Supplier,
  SupplierReturn,
} from '../types';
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
import { ExpiryBadge, StatTile } from './stock-ui';

import {
  ReceptionDocument,
  ReceptionDocumentButtons,
  type ReceptionDocumentKind,
} from './ReceptionDocument';

type Tab = 'receptions' | 'returns' | 'suppliers';
const TABS: { value: Tab; label: string }[] = [
  { value: 'receptions', label: 'Réceptions' },
  { value: 'returns', label: 'Retours' },
  { value: 'suppliers', label: 'Fournisseurs' },
];

/**
 * Réceptions et fournisseurs (PRD F-02, F-07). Un bon se saisit en brouillon (attendu, reçu,
 * abîmé, lot, péremption, prix), puis une personne habilitée le valide : le stock entre alors,
 * lot par lot. Les retours sortent du stock avec un motif.
 */
export function ReceptionsScreen() {
  const [tab, setTab] = useState<Tab>('receptions');
  const [open, setOpen] = useState<string | 'new' | null>(null);

  if (open) return <ReceptionPage id={open === 'new' ? null : open} onBack={() => setOpen(null)} />;

  return (
    <>
      <div
        role="tablist"
        aria-label="Sections"
        className="mb-5 inline-flex w-full rounded-lg bg-slate-100 p-1 sm:w-auto"
      >
        {TABS.map((t) => (
          <button
            key={t.value}
            type="button"
            role="tab"
            aria-selected={tab === t.value}
            onClick={() => setTab(t.value)}
            className={`flex-1 rounded-md px-4 py-1.5 text-sm font-medium sm:flex-none ${
              tab === t.value ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'receptions' && <ReceptionList onOpen={setOpen} />}
      {tab === 'returns' && <ReturnList />}
      {tab === 'suppliers' && <SupplierList />}
    </>
  );
}

// --- Liste des réceptions ----------------------------------------------------------------------

const STATUS_FILTERS: { value: '' | ReceptionStatus; label: string }[] = [
  { value: '', label: 'Toutes' },
  { value: 'draft', label: 'Brouillons' },
  { value: 'validated', label: 'Validées' },
  { value: 'cancelled', label: 'Annulées' },
];

function StatusBadge({ status }: { status: ReceptionStatus }) {
  const tone = status === 'validated' ? 'green' : status === 'draft' ? 'amber' : 'slate';
  return <Badge tone={tone}>{RECEPTION_STATUS_LABELS[status]}</Badge>;
}

function GapBadge({ r }: { r: ReceptionSummary }) {
  if (r.totals.linesWithGap === 0) return <Badge tone="green">Conforme</Badge>;
  return (
    <Badge tone="amber">
      {r.totals.linesWithGap} écart{r.totals.linesWithGap > 1 ? 's' : ''}
    </Badge>
  );
}

function ReceptionList({ onOpen }: { onOpen: (id: string | 'new') => void }) {
  const { can } = useSession();
  const [status, setStatus] = useState<'' | ReceptionStatus>('');
  const list = useResource(
    () => get<ReceptionSummary[]>(`/receptions?limit=200${status ? `&status=${status}` : ''}`),
    [status],
  );
  const rows = list.data ?? [];

  return (
    <>
      <PageHeader
        title="Réceptions fournisseurs"
        subtitle="Saisissez le bon de livraison : quantités attendues, reçues et abîmées, lots et péremptions. Le stock n'entre qu'à la validation, par une personne habilitée."
        actions={
          can('reception', 'create') && (
            <Button onClick={() => onOpen('new')}>Nouvelle réception</Button>
          )
        }
      />
      <div className="mb-4 flex flex-wrap gap-2">
        {STATUS_FILTERS.map((f) => (
          <button
            key={f.value}
            type="button"
            aria-pressed={status === f.value}
            onClick={() => setStatus(f.value)}
            className={`rounded-full px-3 py-1 text-xs font-medium ring-1 ${
              status === f.value
                ? 'bg-pharvo-600 text-white ring-pharvo-600'
                : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>
      <ErrorBox error={list.error} />

      <div className="space-y-2 md:hidden">
        {list.data && rows.length === 0 && (
          <p className="py-8 text-center text-sm text-slate-500">Aucune réception</p>
        )}
        {rows.map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={() => onOpen(r.id)}
            className="block w-full rounded-lg bg-white p-3 text-left shadow-sm ring-1 ring-slate-200 active:bg-slate-50"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate font-medium">{r.supplierName}</div>
                <div className="text-xs text-slate-500">
                  Bon <span className="font-mono">{r.deliveryRef}</span> du{' '}
                  {formatDay(r.documentDate)}
                </div>
              </div>
              <StatusBadge status={r.status} />
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <span>
                {r.totals.lines} ligne{r.totals.lines > 1 ? 's' : ''}
              </span>
              <GapBadge r={r} />
              {r.status === 'validated' && <span>{formatXof(r.acceptedValueXof)}</span>}
            </div>
          </button>
        ))}
      </div>

      <Card className="hidden md:block">
        <Table
          head={['Bon', 'Fournisseur', 'Lignes', 'Écarts', 'Valeur entrée', 'Statut']}
          empty={list.data ? 'Aucune réception' : 'Chargement…'}
        >
          {rows.map((r) => (
            <tr
              key={r.id}
              onClick={() => onOpen(r.id)}
              className="cursor-pointer hover:bg-slate-50"
            >
              <td className="px-4 py-3">
                <div className="font-mono text-sm">{r.deliveryRef}</div>
                <div className="text-xs text-slate-500">{formatDay(r.documentDate)}</div>
              </td>
              <td className="px-4 py-3 font-medium">{r.supplierName}</td>
              <td className="px-4 py-3">{r.totals.lines}</td>
              <td className="px-4 py-3">
                <GapBadge r={r} />
              </td>
              <td className="whitespace-nowrap px-4 py-3">
                {r.status === 'validated' ? formatXof(r.acceptedValueXof) : '—'}
              </td>
              <td className="px-4 py-3">
                <StatusBadge status={r.status} />
              </td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}

// --- Saisie et consultation d'une réception ----------------------------------------------------

interface DraftLine {
  key: string;
  productId: string;
  productName: string;
  productPresentation: string | null;
  expectedQty: string;
  receivedQty: string;
  damagedQty: string;
  lotNumber: string;
  expiresOn: string;
  purchasePriceXof: string;
}

let lineKey = 0;
const nextKey = () => `l${(lineKey += 1)}`;
const int = (v: string) => (v === '' ? 0 : Number(v));
const digits = (v: string) => v.replace(/[^\d]/g, '');

function toNumbers(l: DraftLine) {
  return {
    expectedQty: int(l.expectedQty),
    receivedQty: int(l.receivedQty),
    damagedQty: int(l.damagedQty),
    lotNumber: l.lotNumber.trim() || null,
    expiresOn: l.expiresOn || null,
    purchasePriceXof: l.purchasePriceXof === '' ? null : Number(l.purchasePriceXof),
  };
}

function ReceptionPage({ id, onBack }: { id: string | null; onBack: () => void }) {
  const [currentId, setCurrentId] = useState(id);
  const detail = useResource(
    () => (currentId ? get<ReceptionDetail>(`/receptions/${currentId}`) : Promise.resolve(null)),
    [currentId],
  );
  const { can } = useSession();
  const [document, setDocument] = useState<ReceptionDocumentKind | null>(null);

  if (currentId && !detail.data) {
    return (
      <>
        <BackLink onBack={onBack} />
        <ErrorBox error={detail.error} />
        {!detail.error && <p className="text-slate-500">Chargement…</p>}
      </>
    );
  }
  const r = detail.data;
  if (r && document) {
    return <ReceptionDocument r={r} kind={document} onBack={() => setDocument(null)} />;
  }
  if (r && (r.status !== 'draft' || !can('reception', 'create'))) {
    return (
      <ReceptionView r={r} onBack={onBack} onChanged={detail.reload} onDocument={setDocument} />
    );
  }
  return (
    <ReceptionEditor
      key={r ? `${r.id}:${r.version}` : 'new'}
      initial={r}
      onBack={onBack}
      onDocument={setDocument}
      onSaved={(saved) => {
        if (saved.id !== currentId) setCurrentId(saved.id);
        else detail.reload();
      }}
    />
  );
}

function BackLink({ onBack }: { onBack: () => void }) {
  return (
    <button
      type="button"
      onClick={onBack}
      className="mb-3 text-sm font-medium text-pharvo-700 hover:underline"
    >
      ← Toutes les réceptions
    </button>
  );
}

function ReceptionEditor({
  initial,
  onBack,
  onDocument,
  onSaved,
}: {
  initial: ReceptionDetail | null;
  onBack: () => void;
  onDocument: (kind: ReceptionDocumentKind) => void;
  onSaved: (r: ReceptionDetail) => void;
}) {
  const { can } = useSession();
  const today = dakarToday();
  const suppliers = useResource(() => get<Supplier[]>('/suppliers'));
  const [supplierId, setSupplierId] = useState(initial?.supplierId ?? '');
  const [deliveryRef, setDeliveryRef] = useState(initial?.deliveryRef ?? '');
  const [documentDate, setDocumentDate] = useState(initial?.documentDate ?? today);
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [lines, setLines] = useState<DraftLine[]>(
    () =>
      initial?.lines.map((l) => ({
        key: nextKey(),
        productId: l.productId,
        productName: l.productName,
        productPresentation: l.productPresentation,
        expectedQty: String(l.expectedQty),
        receivedQty: String(l.receivedQty),
        damagedQty: String(l.damagedQty),
        lotNumber: l.lotNumber ?? '',
        expiresOn: l.expiresOn ?? '',
        purchasePriceXof: l.purchasePriceXof === null ? '' : String(l.purchasePriceXof),
      })) ?? [],
  );
  const [dirty, setDirty] = useState(initial === null);
  const [confirming, setConfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const { busy, error, run } = useAction();

  const touch = () => setDirty(true);
  const setLine = (key: string, patch: Partial<DraftLine>) => {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
    touch();
  };

  const numeric = lines.map(toNumbers);
  const totals = receptionTotals(numeric);
  const problems = numeric.map((l) => lineProblems(l, today));
  const ready = lines.length > 0 && problems.every((p) => p.length === 0);

  const body = () => ({
    supplierId,
    deliveryRef: deliveryRef.trim(),
    documentDate,
    notes: notes.trim() || null,
    lines: lines.map((l) => ({ productId: l.productId, ...toNumbers(l) })),
  });

  const save = () =>
    run(async () => {
      const saved = initial
        ? await post<ReceptionDetail>(`/receptions/${initial.id}`, {
            reception: body(),
            version: initial.version,
          })
        : await post<ReceptionDetail>('/receptions', body());
      setDirty(false);
      onSaved(saved);
    });

  const activeSuppliers = (suppliers.data ?? []).filter((s) => s.status === 'active');

  return (
    <>
      <BackLink onBack={onBack} />
      <PageHeader
        title={initial ? `Réception — bon ${initial.deliveryRef}` : 'Nouvelle réception'}
        subtitle={
          initial
            ? `Brouillon créé par ${initial.createdByName} le ${formatDate(initial.createdAt)}. Le stock n'entrera qu'à la validation.`
            : 'Commencez par le document du fournisseur, puis ajoutez les produits du bon.'
        }
        actions={
          initial && (
            <>
              <StatusBadge status="draft" />
              {/* Les documents reprennent la version enregistrée : pas de tirage à moitié saisi. */}
              {!dirty && initial.lines.length > 0 && (
                <ReceptionDocumentButtons onOpen={onDocument} />
              )}
            </>
          )
        }
      />

      <Card className="mb-4 grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Fournisseur">
          <select
            className={inputClass}
            value={supplierId}
            onChange={(e) => {
              setSupplierId(e.target.value);
              touch();
            }}
          >
            <option value="">Choisir…</option>
            {activeSuppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="N° du bon de livraison">
          <input
            className={`${inputClass} font-mono`}
            value={deliveryRef}
            onChange={(e) => {
              setDeliveryRef(e.target.value);
              touch();
            }}
          />
        </Field>
        <Field label="Date du document">
          <input
            type="date"
            className={inputClass}
            value={documentDate}
            max={today}
            onChange={(e) => {
              setDocumentDate(e.target.value);
              touch();
            }}
          />
        </Field>
        <Field label="Remarque">
          <input
            className={inputClass}
            value={notes}
            onChange={(e) => {
              setNotes(e.target.value);
              touch();
            }}
          />
        </Field>
        {suppliers.data && activeSuppliers.length === 0 && (
          <div className="sm:col-span-2 lg:col-span-4">
            <Notice>
              Aucun fournisseur enregistré : demandez au titulaire d'en créer un dans l'onglet «
              Fournisseurs ».
            </Notice>
          </div>
        )}
      </Card>

      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Produits du bon</h2>
      </div>
      <ProductPicker
        onPick={(p) => {
          setLines((ls) => [
            ...ls,
            {
              key: nextKey(),
              productId: p.id,
              productName: p.name,
              productPresentation: p.presentation,
              expectedQty: '',
              receivedQty: '',
              damagedQty: '',
              lotNumber: '',
              expiresOn: '',
              purchasePriceXof: '',
            },
          ]);
          touch();
        }}
      />

      <div className="mt-3 space-y-3">
        {lines.length === 0 && (
          <Card className="p-6 text-center text-sm text-slate-500">
            Aucun produit. Recherchez un produit par son nom ou scannez son code-barres.
          </Card>
        )}
        {lines.map((l, i) => {
          const n = numeric[i]!;
          const g = lineGaps(n);
          return (
            <Card key={l.key} className="p-3 sm:p-4">
              <div className="mb-3 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium">
                    {i + 1}. {l.productName}
                  </div>
                  {l.productPresentation && (
                    <div className="text-xs text-slate-500">{l.productPresentation}</div>
                  )}
                </div>
                <Button
                  variant="ghost"
                  aria-label={`Retirer ${l.productName}`}
                  onClick={() => {
                    setLines((ls) => ls.filter((x) => x.key !== l.key));
                    touch();
                  }}
                >
                  Retirer
                </Button>
              </div>
              <div className="grid grid-cols-3 gap-2 sm:gap-3 lg:grid-cols-6">
                <QtyInput
                  label="Attendu"
                  value={l.expectedQty}
                  onChange={(v) => setLine(l.key, { expectedQty: v })}
                />
                <QtyInput
                  label="Reçu"
                  value={l.receivedQty}
                  onChange={(v) => setLine(l.key, { receivedQty: v })}
                />
                <QtyInput
                  label="Dont abîmé"
                  value={l.damagedQty}
                  onChange={(v) => setLine(l.key, { damagedQty: v })}
                />
                <label className="col-span-3 block sm:col-span-1">
                  <span className="mb-1 block text-xs font-medium text-slate-600">N° de lot</span>
                  <input
                    className={`${inputClass} font-mono`}
                    value={l.lotNumber}
                    onChange={(e) => setLine(l.key, { lotNumber: e.target.value })}
                  />
                </label>
                <label className="col-span-3 block sm:col-span-1">
                  <span className="mb-1 block text-xs font-medium text-slate-600">Péremption</span>
                  <input
                    type="date"
                    className={inputClass}
                    value={l.expiresOn}
                    onChange={(e) => setLine(l.key, { expiresOn: e.target.value })}
                  />
                </label>
                <label className="col-span-3 block sm:col-span-1">
                  <span className="mb-1 block text-xs font-medium text-slate-600">
                    Prix d'achat unitaire (F CFA)
                  </span>
                  <input
                    className={inputClass}
                    inputMode="numeric"
                    value={l.purchasePriceXof}
                    onChange={(e) => setLine(l.key, { purchasePriceXof: digits(e.target.value) })}
                  />
                </label>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                <span className="text-slate-600">
                  Entrera en stock : <strong>{g.accepted}</strong>
                </span>
                {g.shortage > 0 && <Badge tone="amber">Manque {g.shortage}</Badge>}
                {g.surplus > 0 && <Badge tone="teal">Surplus {g.surplus}</Badge>}
                {g.damaged > 0 && <Badge tone="red">Abîmé {g.damaged}</Badge>}
                {n.expiresOn && g.accepted > 0 && (
                  <ExpiryBadge
                    status={
                      problems[i]!.some((p) => p.includes('périmé'))
                        ? 'expired'
                        : n.expiresOn <= addDays(today, 90)
                          ? 'soon'
                          : 'ok'
                    }
                    expiresOn={n.expiresOn}
                  />
                )}
              </div>
              {problems[i]!.length > 0 && (
                <ul className="mt-2 list-inside list-disc text-xs text-red-700">
                  {problems[i]!.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              )}
            </Card>
          );
        })}
      </div>

      <TotalsCard totals={totals} />

      <ErrorBox error={error} />
      <div className="sticky bottom-0 -mx-4 mt-4 flex flex-wrap justify-end gap-2 border-t border-slate-200 bg-slate-50/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-lg sm:border sm:bg-white">
        {initial && (
          <Button variant="ghost" onClick={() => setCancelling(true)}>
            Annuler le brouillon
          </Button>
        )}
        <Button
          variant="secondary"
          disabled={busy || !supplierId || !deliveryRef.trim() || !dirty}
          onClick={() => void save()}
        >
          {initial ? 'Enregistrer les modifications' : 'Enregistrer le brouillon'}
        </Button>
        {can('reception', 'validate') && initial && (
          <Button
            disabled={busy || dirty || !ready}
            title={
              dirty
                ? 'Enregistrez d’abord vos modifications'
                : !ready
                  ? 'Corrigez les lignes signalées'
                  : undefined
            }
            onClick={() => setConfirming(true)}
          >
            Valider la réception
          </Button>
        )}
      </div>
      {initial && !can('reception', 'validate') && !dirty && (
        <p className="mt-2 text-right text-xs text-slate-500">
          Brouillon enregistré. La validation (entrée en stock) est faite par une personne
          habilitée.
        </p>
      )}

      {confirming && initial && (
        <ValidateModal
          r={initial}
          onClose={() => setConfirming(false)}
          onDone={(r) => {
            setConfirming(false);
            onSaved(r);
          }}
        />
      )}
      {cancelling && initial && (
        <ReasonModal
          title="Annuler ce brouillon"
          description="Le bon restera visible dans la liste, marqué « Annulée ». Rien n'entre en stock."
          confirmLabel="Annuler le brouillon"
          danger
          onClose={() => setCancelling(false)}
          onConfirm={async (reason) => {
            const r = await post<ReceptionDetail>(`/receptions/${initial.id}/cancel`, {
              version: initial.version,
              reason,
            });
            setCancelling(false);
            onSaved(r);
          }}
        />
      )}
    </>
  );
}

function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function QtyInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-slate-600">{label}</span>
      <input
        className={`${inputClass} text-right`}
        inputMode="numeric"
        placeholder="0"
        value={value}
        onChange={(e) => onChange(digits(e.target.value))}
      />
    </label>
  );
}

function TotalsCard({ totals }: { totals: ReturnType<typeof receptionTotals> }) {
  return (
    <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
      <StatTile
        label="Entre en stock"
        value={totals.accepted}
        hint={`sur ${totals.received} reçus`}
      />
      <StatTile
        label="Manquants"
        value={totals.shortage}
        tone={totals.shortage > 0 ? 'amber' : 'slate'}
      />
      <StatTile
        label="Surplus"
        value={totals.surplus}
        tone={totals.surplus > 0 ? 'amber' : 'slate'}
      />
      <StatTile label="Abîmés" value={totals.damaged} tone={totals.damaged > 0 ? 'red' : 'slate'} />
      <StatTile
        label="Valeur d'achat"
        value={formatXof(totals.acceptedValueXof)}
        hint={
          totals.linesWithoutPrice > 0
            ? `${totals.linesWithoutPrice} ligne(s) sans prix`
            : 'dette indicative, règles à valider'
        }
      />
    </div>
  );
}

function ValidateModal({
  r,
  onClose,
  onDone,
}: {
  r: ReceptionDetail;
  onClose: () => void;
  onDone: (r: ReceptionDetail) => void;
}) {
  const { busy, error, run } = useAction();
  return (
    <Modal title="Valider la réception" onClose={onClose}>
      <p className="text-sm text-slate-700">
        <strong>{r.totals.accepted}</strong> unité(s) vont entrer en stock, réparties sur les lots
        saisis. Cette action est définitive : la réception sera figée et signée à votre nom.
      </p>
      {r.totals.linesWithGap > 0 && (
        <Notice>
          {r.totals.linesWithGap} ligne(s) présentent un écart (manquant {r.totals.shortage},
          surplus {r.totals.surplus}, abîmé {r.totals.damaged}). Ces écarts sont conservés avec la
          réception.
        </Notice>
      )}
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Retour
        </Button>
        <Button
          disabled={busy}
          onClick={() =>
            void run(async () =>
              onDone(
                await post<ReceptionDetail>(`/receptions/${r.id}/validate`, { version: r.version }),
              ),
            )
          }
        >
          Valider et entrer en stock
        </Button>
      </div>
    </Modal>
  );
}

function ReceptionView({
  r,
  onBack,
  onChanged,
  onDocument,
}: {
  r: ReceptionDetail;
  onBack: () => void;
  onChanged: () => void;
  onDocument: (kind: ReceptionDocumentKind) => void;
}) {
  const { can } = useSession();
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <BackLink onBack={onBack} />
      <PageHeader
        title={`Réception — bon ${r.deliveryRef}`}
        subtitle={`${r.supplierName} · document du ${formatDay(r.documentDate)}`}
        actions={
          <>
            <StatusBadge status={r.status} />
            {r.status !== 'cancelled' && r.lines.length > 0 && (
              <ReceptionDocumentButtons onOpen={onDocument} />
            )}
            {r.status === 'draft' && can('reception', 'validate') && (
              <Button disabled={!r.ready} onClick={() => setConfirming(true)}>
                Valider la réception
              </Button>
            )}
          </>
        }
      />
      <Card className="mb-4 grid gap-3 p-4 text-sm sm:grid-cols-3">
        <div>
          <div className="text-xs text-slate-500">Saisie</div>
          <div>
            {r.createdByName} · {formatDate(r.createdAt)}
          </div>
        </div>
        {r.validatedAt && (
          <div>
            <div className="text-xs text-slate-500">Validée</div>
            <div>
              {r.validatedByName} · {formatDate(r.validatedAt)}
            </div>
          </div>
        )}
        {r.cancelledAt && (
          <div>
            <div className="text-xs text-slate-500">Annulée</div>
            <div>
              {r.cancelledByName} · {formatDate(r.cancelledAt)}
            </div>
            <div className="text-xs italic text-slate-500">« {r.cancelReason} »</div>
          </div>
        )}
        {r.notes && (
          <div>
            <div className="text-xs text-slate-500">Remarque</div>
            <div>{r.notes}</div>
          </div>
        )}
      </Card>

      <div className="space-y-2 md:hidden">
        {r.lines.map((l) => (
          <Card key={l.id} className="p-3 text-sm">
            <div className="font-medium">{l.productName}</div>
            <div className="text-xs text-slate-500">
              {l.lotNumber ? (
                <>
                  Lot <span className="font-mono">{l.lotNumber}</span> · exp.{' '}
                  {formatDay(l.expiresOn)}
                </>
              ) : (
                'Sans lot'
              )}
            </div>
            <div className="mt-2 text-xs text-slate-600">
              Attendu {l.expectedQty} · reçu {l.receivedQty} · abîmé {l.damagedQty} ·{' '}
              <strong>en stock {l.gaps.accepted}</strong>
            </div>
            <LineGapBadges l={l} />
          </Card>
        ))}
      </div>
      <Card className="hidden md:block">
        <Table
          head={[
            'Produit',
            'Lot',
            'Attendu',
            'Reçu',
            'Abîmé',
            'En stock',
            "Prix d'achat",
            'Écarts',
          ]}
        >
          {r.lines.map((l) => (
            <tr key={l.id}>
              <td className="px-4 py-3 font-medium">{l.productName}</td>
              <td className="px-4 py-3 text-xs">
                {l.lotNumber ? (
                  <>
                    <div className="font-mono">{l.lotNumber}</div>
                    <div className="text-slate-500">exp. {formatDay(l.expiresOn)}</div>
                  </>
                ) : (
                  '—'
                )}
              </td>
              <td className="px-4 py-3">{l.expectedQty}</td>
              <td className="px-4 py-3">{l.receivedQty}</td>
              <td className="px-4 py-3">{l.damagedQty}</td>
              <td className="px-4 py-3 font-medium">{l.gaps.accepted}</td>
              <td className="whitespace-nowrap px-4 py-3">{formatXof(l.purchasePriceXof)}</td>
              <td className="px-4 py-3">
                <LineGapBadges l={l} />
              </td>
            </tr>
          ))}
        </Table>
      </Card>
      <TotalsCard totals={r.totals} />
      {confirming && (
        <ValidateModal
          r={r}
          onClose={() => setConfirming(false)}
          onDone={() => {
            setConfirming(false);
            onChanged();
          }}
        />
      )}
    </>
  );
}

function LineGapBadges({ l }: { l: ReceptionDetail['lines'][number] }) {
  const g = l.gaps;
  if (!g.shortage && !g.surplus && !g.damaged) return <Badge tone="green">Conforme</Badge>;
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {g.shortage > 0 && <Badge tone="amber">Manque {g.shortage}</Badge>}
      {g.surplus > 0 && <Badge tone="teal">Surplus {g.surplus}</Badge>}
      {g.damaged > 0 && <Badge tone="red">Abîmé {g.damaged}</Badge>}
    </div>
  );
}

/** Recherche d'un produit actif par nom ou code-barres (douchette : le code suivi d'Entrée). */
function ProductPicker({ onPick }: { onPick: (p: Product) => void }) {
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);
  const results = useResource(
    () =>
      q.length >= 2
        ? get<Product[]>(`/catalog/products?limit=8&q=${encodeURIComponent(q)}`)
        : Promise.resolve([] as Product[]),
    [q],
  );
  const list = results.data ?? [];
  const pick = (p: Product) => {
    onPick(p);
    setSearch('');
    setQ('');
  };
  return (
    <div className="relative">
      <input
        type="search"
        className={inputClass}
        placeholder="Ajouter un produit : nom ou code-barres…"
        aria-label="Ajouter un produit"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && list.length === 1) {
            e.preventDefault();
            pick(list[0]!);
          }
        }}
      />
      {search.trim().length >= 2 && q === search.trim() && (
        <Card className="absolute z-20 mt-1 w-full overflow-hidden">
          {list.length === 0 ? (
            <div className="p-3 text-sm text-slate-500">
              {results.data ? 'Aucun produit actif trouvé' : 'Recherche…'}
            </div>
          ) : (
            <ul className="max-h-72 divide-y divide-slate-100 overflow-y-auto">
              {list.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => pick(p)}
                    className="block w-full px-3 py-2 text-left text-sm hover:bg-slate-50"
                  >
                    <div className="font-medium">{p.name}</div>
                    <div className="text-xs text-slate-500">
                      {p.presentation ?? ''} · stock {p.stock.usable}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </div>
  );
}

// --- Retours fournisseurs ------------------------------------------------------------------------

function ReturnList() {
  const { can } = useSession();
  const returns = useResource(() => get<SupplierReturn[]>('/supplier-returns?limit=200'));
  const [creating, setCreating] = useState(false);
  const rows = returns.data ?? [];
  return (
    <>
      <PageHeader
        title="Retours fournisseurs"
        subtitle="Un retour sort des quantités de lots précis (lot rappelé, abîmé, périmé…), avec un motif conservé au journal."
        actions={
          can('reception', 'validate') && (
            <Button onClick={() => setCreating(true)}>Nouveau retour</Button>
          )
        }
      />
      <ErrorBox error={returns.error} />
      {returns.data && rows.length === 0 && (
        <Card className="p-6 text-center text-sm text-slate-500">Aucun retour enregistré</Card>
      )}
      <div className="space-y-3">
        {rows.map((r) => (
          <Card key={r.id} className="p-3 text-sm sm:p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="font-medium">{r.supplierName}</div>
                <div className="text-xs text-slate-500">
                  {formatDate(r.createdAt)} · {r.createdByName}
                  {r.returnRef && (
                    <>
                      {' '}
                      · bon <span className="font-mono">{r.returnRef}</span>
                    </>
                  )}
                </div>
              </div>
              <Badge>{r.lines.reduce((n, l) => n + l.quantity, 0)} unité(s)</Badge>
            </div>
            <ul className="mt-2 space-y-0.5 text-xs text-slate-600">
              {r.lines.map((l) => (
                <li key={l.lotId}>
                  {l.productName} — lot <span className="font-mono">{l.lotNumber}</span> :{' '}
                  <span className="font-mono text-red-700">−{l.quantity}</span>
                </li>
              ))}
            </ul>
            <div className="mt-2 text-xs italic text-slate-500">« {r.reason} »</div>
          </Card>
        ))}
      </div>
      {creating && (
        <ReturnModal
          onClose={() => setCreating(false)}
          onDone={() => {
            setCreating(false);
            returns.reload();
          }}
        />
      )}
    </>
  );
}

interface ReturnLine {
  key: string;
  productName: string;
  lots: ProductDetail['lots'];
  lotId: string;
  quantity: string;
}

function ReturnModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const suppliers = useResource(() => get<Supplier[]>('/suppliers'));
  const [supplierId, setSupplierId] = useState('');
  const [returnRef, setReturnRef] = useState('');
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<ReturnLine[]>([]);
  const { busy, error, setError, run } = useAction();

  const addProduct = async (p: Product) => {
    try {
      const d = await get<ProductDetail>(`/catalog/products/${p.id}`);
      const lots = d.lots.filter((l) => l.quantity > 0);
      if (!lots.length) {
        setError(`« ${p.name} » n'a aucun lot en stock`);
        return;
      }
      setError(null);
      setLines((ls) => [
        ...ls,
        { key: nextKey(), productName: p.name, lots, lotId: lots[0]!.id, quantity: '' },
      ]);
    } catch {
      setError('Impossible de charger les lots du produit');
    }
  };

  const valid =
    supplierId &&
    reason.trim().length >= 3 &&
    lines.length > 0 &&
    lines.every((l) => {
      const lot = l.lots.find((x) => x.id === l.lotId);
      return int(l.quantity) > 0 && lot !== undefined && int(l.quantity) <= lot.quantity;
    });

  return (
    <Modal title="Nouveau retour fournisseur" onClose={onClose} wide>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Fournisseur">
          <select
            className={inputClass}
            value={supplierId}
            onChange={(e) => setSupplierId(e.target.value)}
          >
            <option value="">Choisir…</option>
            {(suppliers.data ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="N° du bon de retour (facultatif)">
          <input
            className={`${inputClass} font-mono`}
            value={returnRef}
            onChange={(e) => setReturnRef(e.target.value)}
          />
        </Field>
      </div>
      <Field label="Motif (obligatoire)" hint="Conservé dans le journal avec votre nom.">
        <textarea
          className={inputClass}
          rows={2}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <ProductPicker onPick={(p) => void addProduct(p)} />
      <div className="space-y-2">
        {lines.map((l) => {
          const lot = l.lots.find((x) => x.id === l.lotId);
          return (
            <div
              key={l.key}
              className="grid grid-cols-[1fr_6rem] items-end gap-2 rounded-md p-3 ring-1 ring-slate-200 sm:grid-cols-[1fr_16rem_6rem_auto]"
            >
              <div className="col-span-2 text-sm font-medium sm:col-span-1">{l.productName}</div>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-600">Lot</span>
                <select
                  className={inputClass}
                  value={l.lotId}
                  onChange={(e) =>
                    setLines((ls) =>
                      ls.map((x) => (x.key === l.key ? { ...x, lotId: e.target.value } : x)),
                    )
                  }
                >
                  {l.lots.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.lotNumber} · exp. {formatDay(x.expiresOn)} · {x.quantity} en stock
                    </option>
                  ))}
                </select>
              </label>
              <QtyInput
                label={`Qté (max ${lot?.quantity ?? 0})`}
                value={l.quantity}
                onChange={(v) =>
                  setLines((ls) => ls.map((x) => (x.key === l.key ? { ...x, quantity: v } : x)))
                }
              />
              <Button
                variant="ghost"
                className="col-span-2 sm:col-span-1"
                onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
              >
                Retirer
              </Button>
            </div>
          );
        })}
      </div>
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Annuler
        </Button>
        <Button
          disabled={busy || !valid}
          onClick={() =>
            void run(async () => {
              await post('/supplier-returns', {
                supplierId,
                returnRef: returnRef.trim() || null,
                reason: reason.trim(),
                lines: lines.map((l) => ({ lotId: l.lotId, quantity: int(l.quantity) })),
              });
              onDone();
            })
          }
        >
          Enregistrer le retour
        </Button>
      </div>
    </Modal>
  );
}

// --- Fournisseurs --------------------------------------------------------------------------------

function SupplierList() {
  const { can } = useSession();
  const canConfigure = can('reception', 'configure');
  const [archived, setArchived] = useState(false);
  const suppliers = useResource(
    () => get<Supplier[]>(`/suppliers${archived ? '?archived=true' : ''}`),
    [archived],
  );
  const [editing, setEditing] = useState<Supplier | 'new' | null>(null);
  const [archiving, setArchiving] = useState<Supplier | null>(null);
  const rows = suppliers.data ?? [];

  return (
    <>
      <PageHeader
        title="Fournisseurs"
        subtitle="Grossistes et laboratoires. Un fournisseur ne se supprime pas : il s'archive, son historique reste consultable."
        actions={
          canConfigure && <Button onClick={() => setEditing('new')}>Nouveau fournisseur</Button>
        }
      />
      <label className="mb-3 flex items-center gap-2 text-xs text-slate-600">
        <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />
        Afficher les fournisseurs archivés
      </label>
      <ErrorBox error={suppliers.error} />
      {suppliers.data && rows.length === 0 && (
        <Card className="p-6 text-center text-sm text-slate-500">Aucun fournisseur</Card>
      )}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {rows.map((s) => (
          <Card key={s.id} className="flex flex-col p-4 text-sm">
            <div className="flex items-start justify-between gap-2">
              <div className="font-medium">{s.name}</div>
              {s.status === 'archived' && <Badge>Archivé</Badge>}
            </div>
            <div className="mt-1 space-y-0.5 text-xs text-slate-600">
              {s.phone && <div>{s.phone}</div>}
              {s.email && <div>{s.email}</div>}
              {s.address && <div>{s.address}</div>}
            </div>
            <div className="mt-2 text-xs text-slate-500">
              {s.receptionCount} réception(s) validée(s)
              {s.lastReceptionAt && ` · dernière le ${formatDate(s.lastReceptionAt)}`}
            </div>
            {canConfigure && s.status === 'active' && (
              <div className="mt-3 flex gap-2">
                <Button variant="secondary" onClick={() => setEditing(s)}>
                  Modifier
                </Button>
                <Button variant="ghost" onClick={() => setArchiving(s)}>
                  Archiver
                </Button>
              </div>
            )}
          </Card>
        ))}
      </div>
      {editing && (
        <SupplierModal
          supplier={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            suppliers.reload();
          }}
        />
      )}
      {archiving && (
        <ReasonModal
          title={`Archiver « ${archiving.name} »`}
          description="Il ne sera plus proposé pour les nouvelles réceptions. Son historique reste visible."
          confirmLabel="Archiver"
          danger
          onClose={() => setArchiving(null)}
          onConfirm={async (reason) => {
            await post(`/suppliers/${archiving.id}/archive`, { reason });
            setArchiving(null);
            suppliers.reload();
          }}
        />
      )}
    </>
  );
}

function SupplierModal({
  supplier,
  onClose,
  onSaved,
}: {
  supplier: Supplier | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(supplier?.name ?? '');
  const [phone, setPhone] = useState(supplier?.phone ?? '');
  const [email, setEmail] = useState(supplier?.email ?? '');
  const [address, setAddress] = useState(supplier?.address ?? '');
  const [notes, setNotes] = useState(supplier?.notes ?? '');
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  const body = {
    name: name.trim(),
    phone: phone.trim() || null,
    email: email.trim() || null,
    address: address.trim() || null,
    notes: notes.trim() || null,
  };
  return (
    <Modal
      title={supplier ? `Modifier « ${supplier.name} »` : 'Nouveau fournisseur'}
      onClose={onClose}
    >
      <Field label="Nom">
        <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Téléphone">
          <input
            className={inputClass}
            inputMode="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        </Field>
        <Field label="E-mail">
          <input
            className={inputClass}
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
      </div>
      <Field label="Adresse">
        <input
          className={inputClass}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
        />
      </Field>
      <Field label="Notes" hint="Jours de livraison, représentant, conditions…">
        <textarea
          className={inputClass}
          rows={2}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </Field>
      {supplier && (
        <Field label="Motif de la modification (obligatoire)">
          <input
            className={inputClass}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
      )}
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Annuler
        </Button>
        <Button
          disabled={
            busy || name.trim().length < 2 || (supplier !== null && reason.trim().length < 3)
          }
          onClick={() =>
            void run(async () => {
              if (supplier) {
                await post(`/suppliers/${supplier.id}`, { supplier: body, reason: reason.trim() });
              } else {
                await post('/suppliers', body);
              }
              onSaved();
            })
          }
        >
          Enregistrer
        </Button>
      </div>
    </Modal>
  );
}
