import type { OperationEnvelope } from './operation';

/**
 * Entrée du journal telle qu'elle est hachée et stockée.
 * Tous les horodatages sont normalisés en ISO 8601 UTC à la milliseconde, pour que le serveur
 * et un poste obtiennent exactement le même hachage à partir des mêmes données.
 */
export interface JournalEntry extends OperationEnvelope {
  /** Rang de l'opération dans la chaîne de son officine (1, 2, 3…). */
  seq: number;
  /** Horodatage d'enregistrement serveur, ISO 8601 UTC. */
  serverTs: string;
}

export function normalizeTimestamp(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new RangeError(`Horodatage invalide : ${String(value)}`);
  return date.toISOString();
}

/** Construit l'entrée canonique à hacher (champ par champ, sans attribut superflu). */
export function toJournalEntry(
  op: OperationEnvelope,
  seq: number,
  serverTs: string | Date,
): JournalEntry {
  return {
    id: op.id,
    tenantId: op.tenantId,
    seq,
    type: op.type,
    authorId: op.authorId,
    deviceId: op.deviceId,
    cashSessionId: op.cashSessionId,
    localTs: normalizeTimestamp(op.localTs),
    serverTs: normalizeTimestamp(serverTs),
    amountXof: op.amountXof,
    linkedOperationId: op.linkedOperationId,
    reason: op.reason,
    payload: op.payload,
  };
}
