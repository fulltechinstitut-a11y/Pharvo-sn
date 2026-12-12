import type { PoolClient } from 'pg';

/**
 * Caisse où une vente hors-ligne a été encaissée (ADR-0024) : la session de la même personne,
 * sur le même poste, ouverte à l'heure de la vente. Dix minutes de tolérance pour l'horloge du
 * poste. S'emploie avec l'alias `i` pour `offline_sale_issues`.
 */
export const ORIGIN_SESSION_SQL = `
  (SELECT cs.id FROM cash_sessions cs
   WHERE cs.user_id = i.user_id AND cs.device_id = i.device_id
     AND cs.opened_at <= i.client_created_at + interval '10 minutes'
     AND (cs.closed_at IS NULL OR cs.closed_at >= i.client_created_at - interval '10 minutes')
   ORDER BY cs.opened_at DESC LIMIT 1)`;

const PAID_SQL = (cashOnly: boolean) => `
  (SELECT coalesce(sum((p->>'amountXof')::bigint), 0)
   FROM jsonb_array_elements(i.payload->'payments') p
   ${cashOnly ? `WHERE p->>'method' = 'cash'` : ''})`;

export interface OfflineUnrecorded {
  count: number;
  totalXof: number;
  cashXof: number;
}

/**
 * Ventes hors-ligne encaissées dans ces caisses mais pas (encore) enregistrées : en attente de
 * décision ou rejetées. Elles expliquent un excédent de caisse ; elles ne changent pas le fonds
 * théorique.
 */
export async function offlineUnrecordedBySession(
  client: PoolClient,
  sessionIds: string[],
): Promise<Map<string, OfflineUnrecorded>> {
  const out = new Map<string, OfflineUnrecorded>();
  if (!sessionIds.length) return out;
  const { rows } = await client.query<{ id: string; n: string; total: string; cash: string }>(
    `SELECT o.session_id AS id, count(*) AS n, sum(o.total) AS total, sum(o.cash) AS cash
     FROM (
       SELECT ${ORIGIN_SESSION_SQL} AS session_id, ${PAID_SQL(false)} AS total,
              ${PAID_SQL(true)} AS cash
       FROM offline_sale_issues i
       WHERE NOT EXISTS (SELECT 1 FROM offline_sale_decisions d
                         WHERE d.issue_id = i.id AND d.decision = 'recorded')
     ) o
     WHERE o.session_id = ANY($1::uuid[])
     GROUP BY o.session_id`,
    [sessionIds],
  );
  for (const r of rows) {
    out.set(r.id, { count: Number(r.n), totalXof: Number(r.total), cashXof: Number(r.cash) });
  }
  return out;
}
