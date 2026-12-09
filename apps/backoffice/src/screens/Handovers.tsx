import { HANDOVER_STATUS_LABELS, type HandoverStatus } from '@pharvo/domain';
import { get } from '../api';
import { Badge, Card, ErrorBox, formatDate, formatXof, useResource } from '../ui';

export interface Handover {
  id: string;
  drawerName: string;
  deviceName: string;
  createdAt: string;
  fromUserName: string;
  toUserName: string;
  expectedXof: number;
  outgoingCountedXof: number;
  outgoingNote: string | null;
  incomingCountedXof: number;
  incomingNote: string | null;
  outgoingGapXof: number;
  countDifferenceXof: number;
  status: HandoverStatus;
}

export const signedXof = (n: number) =>
  n === 0 ? 'Aucun' : `${n > 0 ? '+' : '−'} ${formatXof(Math.abs(n))}`;

/** Carte d'une passation : qui, quand, comptes, écart du sortant, réserve. */
export function HandoverCard({ h }: { h: Handover }) {
  return (
    <Card className="space-y-2 p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
        <div className="min-w-0">
          <div className="font-semibold break-words">
            {h.drawerName} : {h.fromUserName} → {h.toUserName}
          </div>
          <div className="text-sm text-slate-500">
            {formatDate(h.createdAt)} · {h.deviceName}
          </div>
        </div>
        <span className="shrink-0">
          <Badge tone={h.status === 'accepted' ? 'green' : 'amber'}>
            {HANDOVER_STATUS_LABELS[h.status]}
          </Badge>
        </span>
      </div>
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-sm">
        <dt className="text-slate-500">Espèces attendues</dt>
        <dd className="text-right">{formatXof(h.expectedXof)}</dd>
        <dt className="text-slate-500">Compté par {h.fromUserName}</dt>
        <dd className="text-right">{formatXof(h.outgoingCountedXof)}</dd>
        <dt className="text-slate-500">Écart du sortant</dt>
        <dd className={`text-right font-medium ${h.outgoingGapXof ? 'text-red-700' : ''}`}>
          {signedXof(h.outgoingGapXof)}
        </dd>
        <dt className="text-slate-500">Recompté par {h.toUserName}</dt>
        <dd className="text-right">{formatXof(h.incomingCountedXof)}</dd>
        {h.countDifferenceXof !== 0 && (
          <>
            <dt className="text-slate-500">Différence entre les comptes</dt>
            <dd className="text-right font-medium text-amber-800">
              {signedXof(h.countDifferenceXof)}
            </dd>
          </>
        )}
      </dl>
      {h.outgoingNote && (
        <p className="text-sm break-words text-slate-600">
          {h.fromUserName} : « {h.outgoingNote} »
        </p>
      )}
      {h.incomingNote && (
        <p className="text-sm break-words text-amber-900">
          Réserve de {h.toUserName} : « {h.incomingNote} »
        </p>
      )}
    </Card>
  );
}

/** Dernières passations (écran Caisses et sessions). */
export function RecentHandovers() {
  const list = useResource(() => get<Handover[]>('/cash/handovers?limit=10'));
  return (
    <section className="mb-8">
      <h2 className="mb-3 font-semibold">Dernières passations</h2>
      <ErrorBox error={list.error} />
      {list.data?.length === 0 && (
        <Card className="p-6 text-center text-sm text-slate-500">
          Aucune passation pour l’instant.
        </Card>
      )}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {list.data?.map((h) => (
          <HandoverCard key={h.id} h={h} />
        ))}
      </div>
    </section>
  );
}
