import { randomUUID } from 'node:crypto';
import type { OperationEnvelope } from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { ForbiddenError } from '../common/errors';
import type { AccessLogService } from './access-log.service';
import type { AuthContext } from './auth.types';

/** Opération de gouvernance (comptes, postes) signée par l'utilisateur authentifié. */
export function governanceOp(
  actor: Pick<AuthContext, 'tenantId' | 'userId' | 'deviceId'>,
  type: string,
  payload: Record<string, unknown>,
  reason: string | null = null,
): OperationEnvelope {
  return {
    id: randomUUID(),
    tenantId: actor.tenantId,
    type,
    authorId: actor.userId,
    deviceId: actor.deviceId,
    cashSessionId: null,
    localTs: new Date().toISOString(),
    amountXof: null,
    linkedOperationId: null,
    reason,
    payload,
  };
}

/**
 * Réservé au titulaire / gérant : enregistrement et retrait des postes (ADR-0005).
 * Les autres actions passent par la matrice de permissions (PermissionsService).
 * Tout refus est journalisé (PRD Epic B : « la tentative est journalisée »).
 */
export async function requireOwner(
  auth: AuthContext,
  accessLog: AccessLogService,
  action: string,
): Promise<void> {
  if (auth.isOwner) return;
  await accessLog.record(auth.tenantId, {
    event: 'access.denied',
    userId: auth.userId,
    deviceId: auth.deviceId,
    sessionId: auth.sessionId,
    detail: { action },
  });
  throw new ForbiddenError("Action réservée au titulaire de l'officine");
}

/** Révoque toutes les sessions ouvertes d'un utilisateur ; retourne leur nombre. */
export async function revokeUserSessions(
  client: PoolClient,
  userId: string,
  reason: string,
): Promise<number> {
  const res = await client.query(
    `UPDATE auth_sessions SET revoked_at = now(), revoked_reason = $2
     WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId, reason],
  );
  return res.rowCount ?? 0;
}
