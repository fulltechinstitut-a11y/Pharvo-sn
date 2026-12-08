import { useOnlineStatus } from './useOnlineStatus';

export function StatusBar() {
  const online = useOnlineStatus();
  return (
    <div
      role="status"
      className={`px-3 py-1 text-sm font-medium ${online ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-200 text-amber-950'}`}
    >
      {online
        ? 'En ligne — synchronisation active'
        : 'Hors ligne — les ventes sont conservées localement'}
    </div>
  );
}
