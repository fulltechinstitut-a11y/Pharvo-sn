import { SYNC_STATUS_LABELS } from '@pharvo/domain';
import { useState } from 'react';
import { flushOutbox, useOutbox, type OutboxEntry } from './offline/outbox';
import { Button } from './ui';
import { useOnlineStatus } from './useOnlineStatus';

const fmt = (n: number) => `${new Intl.NumberFormat('fr-FR').format(n)} F`;
const TONE: Record<OutboxEntry['status'], string> = {
  local: 'bg-amber-100 text-amber-900',
  sent: 'bg-sky-100 text-sky-900',
  confirmed: 'bg-emerald-100 text-emerald-900',
  rejected: 'bg-red-100 text-red-900',
  conflict: 'bg-red-100 text-red-900',
};

/** État réseau et file des ventes hors-ligne, toujours visibles (PRD §13 et §17). */
export function StatusBar() {
  const online = useOnlineStatus();
  const entries = useOutbox();
  const [open, setOpen] = useState(false);
  const waiting = entries.filter((e) => e.status === 'local' || e.status === 'sent').length;
  const problems = entries.filter((e) => e.status === 'conflict' || e.status === 'rejected').length;
  return (
    <>
      <div
        role="status"
        className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1 text-sm font-medium ${online ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-200 text-amber-950'}`}
      >
        <span>
          {online
            ? 'En ligne — synchronisation active'
            : 'Hors ligne — les ventes sont gardées sur ce poste. Les données des autres postes peuvent avoir changé.'}
        </span>
        {(waiting > 0 || problems > 0 || entries.length > 0) && (
          <button type="button" className="ml-auto underline" onClick={() => setOpen((o) => !o)}>
            {waiting > 0 ? `${waiting} vente(s) en attente d’envoi` : 'Ventes hors-ligne'}
            {problems > 0 ? ` · ${problems} à traiter` : ''}
          </button>
        )}
      </div>
      {open && (
        <section
          aria-label="Ventes hors-ligne"
          className="no-print border-b border-slate-200 bg-white px-3 py-3 text-sm"
        >
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-slate-600">
              Une vente en conflit ou rejetée est gardée par le serveur : le titulaire décide de la
              suite. Rien n’est corrigé automatiquement.
            </p>
            <Button
              variant="secondary"
              className="py-1 text-sm"
              disabled={!online || waiting === 0}
              onClick={() => void flushOutbox()}
            >
              Envoyer maintenant
            </Button>
          </div>
          <ul className="divide-y divide-slate-100">
            {entries.slice(0, 50).map((e) => (
              <li key={e.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                <div className="min-w-0">
                  <div className="font-medium">
                    H-{e.localNo}
                    {e.saleNo ? ` → ticket n° ${e.saleNo}` : ''} · {fmt(e.totalXof)} ·{' '}
                    {e.cashierName}
                  </div>
                  <div className="text-slate-500">
                    {new Intl.DateTimeFormat('fr-SN', {
                      timeZone: 'Africa/Dakar',
                      dateStyle: 'short',
                      timeStyle: 'short',
                    }).format(new Date(e.clientCreatedAt))}
                  </div>
                  {e.message && <div className="break-words text-red-800">{e.message}</div>}
                </div>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${TONE[e.status]}`}>
                  {SYNC_STATUS_LABELS[e.status]}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
