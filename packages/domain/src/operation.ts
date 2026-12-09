import { z } from 'zod';

/** Statuts de synchronisation visibles sur le poste (PRD §13). */
export const SYNC_STATUSES = ['local', 'sent', 'confirmed', 'rejected', 'conflict'] as const;
export type SyncStatus = (typeof SYNC_STATUSES)[number];

/**
 * Enveloppe commune à toute opération du journal append-only.
 * L'identifiant est un UUID généré sur le poste : il garantit l'idempotence de la synchronisation.
 */
export const operationEnvelopeSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  type: z.string().min(1),
  authorId: z.string().uuid(),
  deviceId: z.string().uuid(),
  cashSessionId: z.string().uuid().nullable(),
  /** Horodatage local du poste, ISO 8601 (UTC ou avec décalage). */
  localTs: z.string().datetime({ offset: true }),
  amountXof: z.number().int().nullable(),
  /** Opération compensée (contre-opération) ou d'origine. */
  linkedOperationId: z.string().uuid().nullable(),
  reason: z.string().max(500).nullable(),
  payload: z.record(z.unknown()),
});

export type OperationEnvelope = z.infer<typeof operationEnvelopeSchema>;

/** Une contre-opération doit toujours référencer l'opération d'origine et porter un motif. */
export function assertCounterOperation(op: OperationEnvelope): void {
  if (!op.linkedOperationId) {
    throw new Error('Une contre-opération doit référencer son opération d’origine');
  }
  if (!op.reason || op.reason.trim() === '') {
    throw new Error('Une contre-opération exige un motif');
  }
}
