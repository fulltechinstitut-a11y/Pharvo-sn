import type { PoolClient } from 'pg';
import { now } from '../access/permissions.service';
import type { AuthContext } from '../identity/auth.types';

export type DashboardScope = 'all' | 'team' | 'own';

/** Filtre « auteurs » en SQL : `NULL` = toute l'officine. */
export const BY = (col: string, n: number) =>
  `($${n}::uuid[] IS NULL OR ${col} = ANY($${n}::uuid[]))`;

/**
 * Personnes dont on voit les opérations selon la portée du droit ; `null` : toute l'officine.
 * Portée « équipe » : les membres actuels des groupes dont la personne est responsable, et
 * elle-même.
 */
export async function scopeAuthors(
  client: PoolClient,
  auth: AuthContext,
  scope: DashboardScope,
): Promise<string[] | null> {
  if (scope === 'all') return null;
  if (scope === 'own') return [auth.userId];
  const { rows } = await client.query<{ user_id: string }>(
    `SELECT DISTINCT m.user_id FROM group_memberships m
     WHERE m.starts_at <= $2 AND (m.ends_at IS NULL OR m.ends_at > $2)
       AND m.group_id IN (SELECT x.group_id FROM group_memberships x
                          WHERE x.user_id = $1 AND x.is_lead AND x.starts_at <= $2
                            AND (x.ends_at IS NULL OR x.ends_at > $2))`,
    [auth.userId, now()],
  );
  return [...new Set([auth.userId, ...rows.map((r) => r.user_id)])];
}
