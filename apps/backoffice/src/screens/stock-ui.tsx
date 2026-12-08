import { dakarToday, daysUntilExpiry, MOVEMENT_RULES, type MovementType } from '@pharvo/domain';
import type { ExpiryStatus } from '../types';
import { Badge } from '../ui';

/** Pastille de péremption d'un lot, avec le nombre de jours restants. */
export function ExpiryBadge({ status, expiresOn }: { status: ExpiryStatus; expiresOn: string }) {
  const days = daysUntilExpiry(expiresOn, dakarToday());
  if (status === 'expired') return <Badge tone="red">Périmé</Badge>;
  if (status === 'soon')
    return (
      <Badge tone="amber">{days === 0 ? 'Expire aujourd’hui' : `Expire dans ${days} j`}</Badge>
    );
  return <Badge tone="green">OK</Badge>;
}

export function movementLabel(type: string): string {
  return type in MOVEMENT_RULES ? MOVEMENT_RULES[type as MovementType].label : type;
}

/** Quantité signée : « +12 » en vert, « −3 » en rouge. */
export function SignedQty({ value }: { value: number }) {
  return (
    <span className={`font-mono font-medium ${value < 0 ? 'text-red-700' : 'text-emerald-700'}`}>
      {value > 0 ? `+${value}` : `−${Math.abs(value)}`}
    </span>
  );
}

/** Carte de chiffre clé (vue d'ensemble du stock). */
export function StatTile({
  label,
  value,
  tone = 'slate',
  hint,
}: {
  label: string;
  value: number | string;
  tone?: 'slate' | 'amber' | 'red';
  hint?: string;
}) {
  const color = { slate: 'text-slate-900', amber: 'text-amber-700', red: 'text-red-700' }[tone];
  return (
    <div className="rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${color}`}>{value}</div>
      {hint && <div className="mt-0.5 text-xs text-slate-500">{hint}</div>}
    </div>
  );
}
