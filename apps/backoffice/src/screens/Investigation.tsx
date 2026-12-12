import {
  INVESTIGATION_MAX_DAYS,
  INVESTIGATION_PRESET_LABELS,
  INVESTIGATION_PRESETS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  SYNC_FILTER_LABELS,
  SYNC_FILTERS,
  type CompareBy,
  type CompareResult,
  type DrillRef,
  type InvestigationOptions,
  type InvestigationPreset,
  type InvestigationResult,
} from '@pharvo/domain';
import { useState, type FormEvent } from 'react';
import { get } from '../api';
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
  PageHeader,
  Table,
  useResource,
} from '../ui';
import { RefDetail } from './Dashboard';
import { ExportButtons } from './ExportButtons';

interface Filters {
  q: string;
  firstDay: string;
  lastDay: string;
  fromTime: string;
  toTime: string;
  userId: string;
  deviceId: string;
  groupId: string;
  productId: string;
  method: string;
  sync: string;
  preset: InvestigationPreset | '';
}

const EMPTY: Filters = {
  q: '',
  firstDay: '',
  lastDay: '',
  fromTime: '',
  toTime: '',
  userId: '',
  deviceId: '',
  groupId: '',
  productId: '',
  method: '',
  sync: '',
  preset: '',
};

const toQuery = (f: Partial<Filters> & { by?: CompareBy }) =>
  new URLSearchParams(
    Object.entries(f).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== ''),
  ).toString();

const SYNC_TONE = { online: 'slate', offline: 'teal', pending: 'amber' } as const;

/**
 * Investigation (S11, 2e lot ; ADR-0026) : retrouver une opération par ticket, montant,
 * personne, produit ou identifiant, filtrer, ouvrir l'historique des opérations sensibles,
 * comparer équipes et shifts. Chaque résultat ouvre le détail de l'opération.
 */
export function InvestigationScreen() {
  const [tab, setTab] = useState<'search' | 'compare'>('search');
  const options = useResource(() => get<InvestigationOptions>('/investigation/options'), []);
  return (
    <>
      <PageHeader
        title="Investigation"
        subtitle={`Retrouvez une opération et son historique. Par défaut, les 7 dernières journées de caisse ; ${INVESTIGATION_MAX_DAYS} au plus par recherche.`}
      />
      <div role="tablist" aria-label="Vue" className="mb-4 flex gap-2">
        {(
          [
            ['search', 'Recherche'],
            ['compare', 'Comparatif équipes / shifts'],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={`rounded-full px-3 py-1 text-sm ring-1 ${
              tab === k
                ? 'bg-pharvo-700 text-white ring-pharvo-700'
                : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <ErrorBox error={options.error} />
      {tab === 'search' ? <Search options={options.data} /> : <Compare />}
    </>
  );
}

function Search({ options }: { options: InvestigationOptions | null }) {
  const [draft, setDraft] = useState<Filters>(EMPTY);
  const [applied, setApplied] = useState<Filters>(EMPTY);
  const [open, setOpen] = useState<DrillRef | null>(null);
  const result = useResource(
    () => get<InvestigationResult>(`/investigation/search?${toQuery(applied)}`),
    [toQuery(applied)],
  );
  const set = (k: keyof Filters) => (e: { target: { value: string } }) =>
    setDraft((d) => ({ ...d, [k]: e.target.value }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setApplied(draft);
  };
  const preset = (p: InvestigationPreset | '') => {
    const next = { ...draft, preset: p };
    setDraft(next);
    setApplied(next);
  };
  const r = result.data;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2" aria-label="Historiques">
        {(['', ...INVESTIGATION_PRESETS] as const).map((p) => (
          <button
            key={p || 'all'}
            type="button"
            aria-pressed={applied.preset === p}
            onClick={() => preset(p)}
            className={`rounded-full px-3 py-1 text-xs ring-1 ${
              applied.preset === p
                ? 'bg-pharvo-50 font-medium text-pharvo-700 ring-pharvo-300'
                : 'bg-white text-slate-600 ring-slate-300 hover:bg-slate-50'
            }`}
          >
            {p ? INVESTIGATION_PRESET_LABELS[p] : 'Toutes les opérations'}
          </button>
        ))}
      </div>
      <Card className="p-4">
        <form onSubmit={submit} className="space-y-3">
          <Field
            label="Rechercher"
            hint="N° de ticket, montant, nom, produit, motif ou identifiant"
          >
            <input
              className={inputClass}
              value={draft.q}
              onChange={set('q')}
              placeholder="ex. 128, 4 500, Ibou, Paracétamol"
            />
          </Field>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Field label="Du">
              <input
                type="date"
                className={inputClass}
                value={draft.firstDay}
                onChange={set('firstDay')}
              />
            </Field>
            <Field label="Au">
              <input
                type="date"
                className={inputClass}
                value={draft.lastDay}
                onChange={set('lastDay')}
              />
            </Field>
            <Field label="De (heure)">
              <input
                type="time"
                className={inputClass}
                value={draft.fromTime}
                onChange={set('fromTime')}
              />
            </Field>
            <Field label="À (heure)">
              <input
                type="time"
                className={inputClass}
                value={draft.toTime}
                onChange={set('toTime')}
              />
            </Field>
            <Select
              label="Caissier / auteur"
              value={draft.userId}
              onChange={set('userId')}
              items={options?.users}
            />
            <Select
              label="Poste"
              value={draft.deviceId}
              onChange={set('deviceId')}
              items={options?.devices}
            />
            <Select
              label="Équipe"
              value={draft.groupId}
              onChange={set('groupId')}
              items={options?.groups}
            />
            <Select
              label="Produit"
              value={draft.productId}
              onChange={set('productId')}
              items={options?.products}
            />
            <Select
              label="Moyen de paiement"
              value={draft.method}
              onChange={set('method')}
              items={PAYMENT_METHODS.map((m) => ({ id: m, name: PAYMENT_METHOD_LABELS[m] }))}
            />
            <Select
              label="Synchronisation"
              value={draft.sync}
              onChange={set('sync')}
              items={SYNC_FILTERS.filter((s) => s !== 'all').map((s) => ({
                id: s,
                name: SYNC_FILTER_LABELS[s],
              }))}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit">Chercher</Button>
            <Button
              variant="secondary"
              onClick={() => {
                setDraft(EMPTY);
                setApplied(EMPTY);
              }}
            >
              Effacer les filtres
            </Button>
          </div>
        </form>
      </Card>
      <ErrorBox error={result.error} />
      {r && (
        <Card>
          <p className="border-b border-slate-100 px-4 py-2 text-sm text-slate-600">
            {r.rows.length} résultat(s) du {formatDay(r.firstDay)} au {formatDay(r.lastDay)}
            {r.truncated && ' — seuls les 500 plus récents sont affichés : affinez la recherche'}
          </p>
          <div className="border-b border-slate-100 px-4 py-2">
            <ExportButtons path={`/exports/investigation?${toQuery(applied)}`} />
          </div>
          <Table
            head={['Date', 'Opération', 'Auteur', 'Validé par', 'Poste', 'Montant']}
            empty="Aucune opération ne correspond."
          >
            {r.rows.map((x) => (
              <tr
                key={`${x.ref.kind}-${x.ref.id}`}
                className="cursor-pointer hover:bg-slate-50"
                onClick={() => setOpen(x.ref)}
              >
                <td className="px-4 py-2 whitespace-nowrap">{formatDate(x.at)}</td>
                <td className="px-4 py-2">
                  <button
                    type="button"
                    className="text-left font-medium text-pharvo-700 hover:underline"
                  >
                    {x.label}
                  </button>{' '}
                  {x.sync !== 'online' && (
                    <Badge tone={SYNC_TONE[x.sync]}>{SYNC_FILTER_LABELS[x.sync]}</Badge>
                  )}
                  {x.detail && <div className="text-xs text-slate-500">{x.detail}</div>}
                  {x.reason && <div className="text-xs text-slate-500">Motif : {x.reason}</div>}
                </td>
                <td className="px-4 py-2">{x.authorName}</td>
                <td className="px-4 py-2">{x.validatorName ?? '—'}</td>
                <td className="px-4 py-2">{x.deviceName ?? '—'}</td>
                <td className="px-4 py-2 text-right whitespace-nowrap">{formatXof(x.amountXof)}</td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
      {open && (
        <Modal title="Détail" onClose={() => setOpen(null)} wide>
          <RefDetail target={open} onOpen={setOpen} onBack={() => setOpen(null)} />
        </Modal>
      )}
    </div>
  );
}

function Select({
  label,
  value,
  onChange,
  items,
}: {
  label: string;
  value: string;
  onChange: (e: { target: { value: string } }) => void;
  items: { id: string; name: string }[] | undefined;
}) {
  return (
    <Field label={label}>
      <select className={inputClass} value={value} onChange={onChange}>
        <option value="">Tous</option>
        {items?.map((i) => (
          <option key={i.id} value={i.id}>
            {i.name}
          </option>
        ))}
      </select>
    </Field>
  );
}

function Compare() {
  const [by, setBy] = useState<CompareBy>('group');
  const [days, setDays] = useState({ firstDay: '', lastDay: '' });
  const result = useResource(
    () => get<CompareResult>(`/investigation/compare?${toQuery({ by, ...days })}`),
    [by, days.firstDay, days.lastDay],
  );
  const r = result.data;
  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-end gap-3 p-4">
        <Field label="Regrouper par">
          <select
            className={inputClass}
            value={by}
            onChange={(e) => setBy(e.target.value as CompareBy)}
          >
            <option value="group">Équipe</option>
            <option value="shift">Shift</option>
          </select>
        </Field>
        <Field label="Du">
          <input
            type="date"
            className={inputClass}
            value={days.firstDay}
            onChange={(e) => setDays((d) => ({ ...d, firstDay: e.target.value }))}
          />
        </Field>
        <Field label="Au">
          <input
            type="date"
            className={inputClass}
            value={days.lastDay}
            onChange={(e) => setDays((d) => ({ ...d, lastDay: e.target.value }))}
          />
        </Field>
      </Card>
      <ErrorBox error={result.error} />
      {r && (
        <Card>
          <p className="border-b border-slate-100 px-4 py-2 text-sm text-slate-600">
            Du {formatDay(r.firstDay)} au {formatDay(r.lastDay)}.{' '}
            {by === 'group'
              ? 'Chaque opération compte pour l’équipe de son auteur au moment où elle a été faite.'
              : 'Chaque opération compte pour le shift pendant lequel elle a été faite.'}
          </p>
          <div className="border-b border-slate-100 px-4 py-2">
            <ExportButtons path={`/exports/compare?${toQuery({ by, ...days })}`} />
          </div>
          <Table
            head={[
              '',
              'Ventes',
              'Annulations et retours',
              'Remises',
              'Écarts',
              'Manquants',
              'Excédents',
            ]}
          >
            {r.rows.map((x) => (
              <tr key={x.key ?? 'outside'}>
                <td className="px-4 py-2 font-medium">{x.name}</td>
                <td className="px-4 py-2">
                  {x.salesCount} · {formatXof(x.salesXof)}
                </td>
                <td className="px-4 py-2">
                  {x.reversalsCount} · {formatXof(x.reversalsXof)}
                </td>
                <td className="px-4 py-2">
                  {x.discountsCount} · {formatXof(x.discountsXof)}
                </td>
                <td className="px-4 py-2">{x.gapsCount}</td>
                <td className="px-4 py-2">{formatXof(x.shortXof)}</td>
                <td className="px-4 py-2">{formatXof(x.overXof)}</td>
              </tr>
            ))}
          </Table>
          <p className="border-t border-slate-100 px-4 py-2 text-sm text-slate-600">
            Écarts contestés (passation avec réserve), non attribués à une équipe :{' '}
            <strong>
              {r.unattributedGaps.count} · {formatXof(r.unattributedGaps.gapXof)}
            </strong>
          </p>
        </Card>
      )}
    </div>
  );
}
