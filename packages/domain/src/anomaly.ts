import { z } from 'zod';
import { ELECTRONIC_METHODS, type ElectronicAmounts } from './cash';
import { PAYMENT_METHOD_LABELS } from './sales';

/**
 * Anomalies de caisse (S8, PRD C-02 / C-03, ADR-0014).
 * Une anomalie s'ouvre d'elle-même quand une session se termine avec un écart (fermeture ou
 * passation) ou quand l'entrant accepte la caisse « avec réserve ». L'écart reste au nom de la
 * personne responsable de la session ; elle peut le justifier. Une personne habilitée
 * (« Session de caisse — Valider ») clôt l'anomalie avec une conclusion motivée ; elle ne peut
 * pas clore une anomalie qui la concerne, sauf le titulaire.
 */

export const ANOMALY_STATUSES = ['open', 'resolved'] as const;
export type AnomalyStatus = (typeof ANOMALY_STATUSES)[number];
export const ANOMALY_STATUS_LABELS: Record<AnomalyStatus, string> = {
  open: 'À traiter',
  resolved: 'Clôturée',
};

export const ANOMALY_EVENT_KINDS = ['justification', 'resolution'] as const;
export type AnomalyEventKind = (typeof ANOMALY_EVENT_KINDS)[number];

const note = z
  .string()
  .trim()
  .min(3, 'Expliquez en quelques mots (3 caractères minimum)')
  .max(500, '500 caractères au plus');

/** Justification de la personne responsable, ou conclusion de la personne habilitée. */
export const anomalyNoteSchema = z.object({ note }).strict();
export type AnomalyNoteInput = z.infer<typeof anomalyNoteSchema>;

/**
 * Une fin de session ouvre-t-elle une anomalie ? Écart d'espèces, réserve de l'entrant, ou écart
 * sur un paiement électronique (ADR-0015).
 */
export function opensAnomaly(
  gapXof: number,
  reserved: boolean,
  electronicGaps: Partial<ElectronicAmounts> | null = null,
): boolean {
  return (
    gapXof !== 0 || reserved || ELECTRONIC_METHODS.some((m) => (electronicGaps?.[m] ?? 0) !== 0)
  );
}

/** Libellé court du motif d'ouverture. */
export function anomalyReason(
  gapXof: number,
  reserved: boolean,
  electronicGaps: Partial<ElectronicAmounts> | null = null,
): string {
  const parts: string[] = [];
  if (gapXof < 0) parts.push('Manque en caisse');
  else if (gapXof > 0) parts.push('Excédent en caisse');
  const methods = ELECTRONIC_METHODS.filter((m) => (electronicGaps?.[m] ?? 0) !== 0);
  if (methods.length) {
    parts.push(`écart ${methods.map((m) => PAYMENT_METHOD_LABELS[m]).join(', ')}`);
  }
  if (reserved) parts.push('réserve de l’entrant');
  const s = parts.join(' et ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Qui peut clore : il faut le droit de valider, et ne pas être concerné (responsable de la
 * session ou entrant de la passation). Le titulaire peut toujours clore.
 */
export function canResolveAnomaly(
  actor: { userId: string; isOwner: boolean; mayValidate: boolean },
  anomaly: { responsibleUserId: string; incomingUserId: string | null },
): { ok: true } | { ok: false; reason: 'no_permission' | 'self' } {
  if (actor.isOwner) return { ok: true };
  if (!actor.mayValidate) return { ok: false, reason: 'no_permission' };
  if (actor.userId === anomaly.responsibleUserId || actor.userId === anomaly.incomingUserId) {
    return { ok: false, reason: 'self' };
  }
  return { ok: true };
}
