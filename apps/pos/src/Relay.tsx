import { relayDue, type Shift } from '@pharvo/domain';
import { useEffect, useState } from 'react';
import { Button } from './ui';

/**
 * Rappel de relève (S8, ADR-0016) : pendant le quart d'heure qui suit une heure de relais, un
 * jour de présence du shift, le poste invite à passer la caisse. Rien n'est bloqué ni fermé.
 */
export function RelayReminder({
  shifts,
  onHandover,
  now: fixedNow,
}: {
  shifts: readonly Shift[];
  /** Absent sans le droit « Passation — créer ». */
  onHandover?: () => void;
  /** Heure imposée (tests). */
  now?: Date;
}) {
  const [now, setNow] = useState(() => fixedNow ?? new Date());
  const [dismissed, setDismissed] = useState<string | null>(null);
  useEffect(() => {
    if (fixedNow) return;
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, [fixedNow]);

  const due = relayDue(now, shifts);
  if (!due) return null;
  // Une relève = un shift un jour donné : « Plus tard » ne la fait pas revenir.
  const key = `${now.toISOString().slice(0, 10)}:${due.shift.start}`;
  if (dismissed === key) return null;
  return (
    <div
      role="status"
      className="no-print flex flex-wrap items-center gap-3 rounded-2xl bg-amber-50 p-4 text-amber-900 ring-1 ring-amber-200 lg:col-span-2"
    >
      <span className="flex-1">
        <strong>Heure de relève</strong> : le shift « {due.shift.name} » commence à{' '}
        {due.shift.start}.{' '}
        {onHandover
          ? 'Passez la caisse à la personne qui prend le relais.'
          : 'Préparez la passation de la caisse.'}
      </span>
      {onHandover && <Button onClick={onHandover}>Passer la caisse</Button>}
      <Button variant="secondary" onClick={() => setDismissed(key)}>
        Plus tard
      </Button>
    </div>
  );
}
