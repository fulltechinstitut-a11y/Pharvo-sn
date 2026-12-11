import {
  ANOMALY_STATUS_LABELS,
  ELECTRONIC_METHODS,
  PAYMENT_METHOD_LABELS,
  type AnomalyStatus,
  type ElectronicAmounts,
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
  formatXof,
  inputClass,
  Modal,
  PageHeader,
  useAction,
  useResource,
} from '../ui';
import { signedXof } from './Handovers';

export interface Anomaly {
  id: string;
  status: AnomalyStatus;
  reason: string;
  createdAt: string;
  drawerName: string;
  responsibleUserId: string;
  responsibleUserName: string;
  incomingUserId: string | null;
  incomingUserName: string | null;
  expectedXof: number;
  countedXof: number;
  gapXof: number;
  reserved: boolean;
  countDifferenceXof: number;
  /** Écarts Wave / Orange Money / carte (déclaré − attendu), moyens en écart seulement. */
  electronicGaps?: Partial<ElectronicAmounts> | null;
  initialNote: string | null;
  events: {
    id: string;
    kind: 'justification' | 'resolution';
    note: string;
    userName: string;
    createdAt: string;
  }[];
  resolvedAt: string | null;
}

type Filter = 'open' | 'resolved' | 'all';
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'open', label: 'À traiter' },
  { key: 'resolved', label: 'Clôturées' },
  { key: 'all', label: 'Toutes' },
];

type Pending = { anomaly: Anomaly; action: 'justify' | 'resolve' } | null;

/**
 * Écarts de caisse (S8, ADR-0014) : chaque écart de fin de session ou réserve de passation
 * ouvre une anomalie. Le responsable la justifie ; une personne habilitée, non concernée, la clôt.
 */
export function AnomaliesScreen() {
  const { me, can } = useSession();
  const [filter, setFilter] = useState<Filter>('open');
  const [pending, setPending] = useState<Pending>(null);
  const list = useResource(
    () => get<Anomaly[]>(`/cash/anomalies${filter === 'all' ? '' : `?status=${filter}`}`),
    [filter],
  );
  const mayValidate = can('cash_session', 'validate');
  const mayJustify = can('cash_session', 'create');

  return (
    <>
      <PageHeader
        title="Écarts de caisse"
        subtitle="Chaque écart constaté à la fermeture ou à la passation, et chaque réserve de l’entrant, est suivi ici jusqu’à sa conclusion. L’écart reste au nom de la personne responsable de la session."
        actions={
          <Button variant="secondary" onClick={list.reload}>
            Actualiser
          </Button>
        }
      />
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
      <ErrorBox error={list.error} />
      {list.data?.length === 0 && (
        <Card className="p-6 text-center text-sm text-slate-500">
          {filter === 'open' ? 'Aucun écart à traiter.' : 'Aucun écart.'}
        </Card>
      )}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {list.data?.map((a) => {
          const concerned = a.responsibleUserId === me.id || a.incomingUserId === me.id;
          return (
            <AnomalyCard
              key={a.id}
              a={a}
              onJustify={
                a.status === 'open' && mayJustify && a.responsibleUserId === me.id
                  ? () => setPending({ anomaly: a, action: 'justify' })
                  : undefined
              }
              onResolve={
                a.status === 'open' && (me.isOwner || (mayValidate && !concerned))
                  ? () => setPending({ anomaly: a, action: 'resolve' })
                  : undefined
              }
              concernedValidator={a.status === 'open' && !me.isOwner && mayValidate && concerned}
            />
          );
        })}
      </div>
      {pending && (
        <NoteModal
          pending={pending}
          onClose={() => setPending(null)}
          onDone={() => {
            setPending(null);
            list.reload();
          }}
        />
      )}
    </>
  );
}

function AnomalyCard({
  a,
  onJustify,
  onResolve,
  concernedValidator,
}: {
  a: Anomaly;
  onJustify?: () => void;
  onResolve?: () => void;
  concernedValidator: boolean;
}) {
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
        <div className="min-w-0">
          <div className="font-semibold break-words">
            {a.reason} · {a.drawerName}
          </div>
          <div className="text-sm text-slate-500">
            {formatDate(a.createdAt)} ·{' '}
            {a.incomingUserName
              ? `Passation ${a.responsibleUserName} → ${a.incomingUserName}`
              : `Fermeture par ${a.responsibleUserName}`}
          </div>
        </div>
        <span className="shrink-0">
          <Badge tone={a.status === 'open' ? 'amber' : 'green'}>
            {ANOMALY_STATUS_LABELS[a.status]}
          </Badge>
        </span>
      </div>
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-sm">
        <dt className="text-slate-500">Espèces attendues</dt>
        <dd className="text-right">{formatXof(a.expectedXof)}</dd>
        <dt className="text-slate-500">Compté par {a.responsibleUserName}</dt>
        <dd className="text-right">{formatXof(a.countedXof)}</dd>
        <dt className="text-slate-500">Écart de {a.responsibleUserName}</dt>
        <dd className={`text-right font-medium ${a.gapXof ? 'text-red-700' : ''}`}>
          {signedXof(a.gapXof)}
        </dd>
        {ELECTRONIC_METHODS.filter((m) => (a.electronicGaps?.[m] ?? 0) !== 0).map((m) => (
          <div key={m} className="contents">
            <dt className="text-slate-500">Écart {PAYMENT_METHOD_LABELS[m]}</dt>
            <dd className="text-right font-medium text-red-700">
              {signedXof(a.electronicGaps![m]!)}
            </dd>
          </div>
        ))}
        {a.countDifferenceXof !== 0 && (
          <>
            <dt className="text-slate-500">Recompte de {a.incomingUserName}</dt>
            <dd className="text-right font-medium text-amber-800">
              {signedXof(a.countDifferenceXof)}
            </dd>
          </>
        )}
      </dl>
      {a.initialNote && (
        <p className="text-sm break-words text-slate-600">
          {a.reserved ? `Réserve de ${a.incomingUserName}` : `Note de ${a.responsibleUserName}`} : «{' '}
          {a.initialNote} »
        </p>
      )}
      {a.events.length > 0 && (
        <ol className="space-y-2 border-l-2 border-slate-200 pl-3 text-sm">
          {a.events.map((e) => (
            <li key={e.id}>
              <div className="text-slate-500">
                {e.kind === 'resolution' ? 'Conclusion' : 'Justification'} de {e.userName} ·{' '}
                {formatDate(e.createdAt)}
              </div>
              <div className="break-words">« {e.note} »</div>
            </li>
          ))}
        </ol>
      )}
      {concernedValidator && (
        <p className="text-xs text-slate-500">
          Cet écart vous concerne : une autre personne habilitée doit le clôturer.
        </p>
      )}
      {(onJustify || onResolve) && (
        <div className="flex flex-wrap justify-end gap-2">
          {onJustify && (
            <Button variant="secondary" onClick={onJustify}>
              Justifier
            </Button>
          )}
          {onResolve && <Button onClick={onResolve}>Clôturer</Button>}
        </div>
      )}
    </Card>
  );
}

function NoteModal({
  pending,
  onClose,
  onDone,
}: {
  pending: NonNullable<Pending>;
  onClose: () => void;
  onDone: () => void;
}) {
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  const resolve = pending.action === 'resolve';
  const a = pending.anomaly;
  return (
    <Modal title={resolve ? 'Clôturer l’écart' : 'Justifier l’écart'} onClose={onClose}>
      <p className="text-sm text-slate-600">
        {a.reason} de {signedXof(a.gapXof)} sur {a.drawerName}, au nom de {a.responsibleUserName}.
      </p>
      <Field
        label={resolve ? 'Conclusion (obligatoire)' : 'Explication (obligatoire)'}
        hint={
          resolve
            ? 'Ce que vous avez constaté et décidé. La conclusion est définitive.'
            : 'Ce qui s’est passé, selon vous. Elle sera lue par la personne qui clôture.'
        }
      >
        <textarea
          className={inputClass}
          rows={3}
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Annuler
        </Button>
        <Button
          disabled={busy || note.trim().length < 3}
          onClick={() =>
            void run(() => post(`/cash/anomalies/${a.id}/${pending.action}`, { note })).then(
              (ok) => ok && onDone(),
            )
          }
        >
          {resolve ? 'Clôturer' : 'Envoyer'}
        </Button>
      </div>
    </Modal>
  );
}
