import { Injectable } from '@nestjs/common';
import {
  dakarToday,
  DEFAULT_EXPIRY_WARNING_DAYS,
  type AisleInput,
  type AisleOverview,
  type AisleStatus,
} from '@pharvo/domain';
import { ConflictError, NotFoundError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';
import { assertLocationsNotFrozen } from './catalog.service';

export interface AisleView {
  id: string;
  name: string;
  description: string | null;
  placement: string | null;
  status: AisleStatus;
  /** Produits actifs rangés dans le rayon. */
  productCount: number;
  createdAt: string;
  updatedAt: string;
}

interface AisleRow {
  id: string;
  name: string;
  description: string | null;
  placement: string | null;
  status: AisleStatus;
  n: string;
  created_at: Date;
  updated_at: Date;
}

const toView = (r: AisleRow): AisleView => ({
  id: r.id,
  name: r.name,
  description: r.description,
  placement: r.placement,
  status: r.status,
  productCount: Number(r.n),
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});

const AISLE_SELECT = `
  SELECT a.id, a.name, a.description, a.placement, a.status, a.created_at, a.updated_at,
         (SELECT count(*) FROM products p WHERE p.aisle_id = a.id AND p.status = 'active') AS n
  FROM aisles a`;

const PG_UNIQUE = '23505';
const duplicateName = (err: { code?: string }): never => {
  if (err.code === PG_UNIQUE) {
    throw new ConflictError('Un rayon porte déjà ce nom (s’il est désactivé, réactivez-le)');
  }
  throw err;
};

/**
 * Rayons (ADR-0031) : repères de rangement physique. Aucune de ces opérations n'écrit de
 * mouvement de stock ; chacune est inscrite au journal avec son auteur.
 */
@Injectable()
export class AislesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
  ) {}

  async list(auth: AuthContext): Promise<AisleView[]> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<AisleRow>(
        `${AISLE_SELECT} ORDER BY a.status, lower(a.name)`,
      );
      return rows.map(toView);
    });
  }

  async create(auth: AuthContext, input: AisleInput): Promise<AisleView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client
        .query<{ id: string }>(
          `INSERT INTO aisles (tenant_id, name, description, placement, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $5) RETURNING id`,
          [auth.tenantId, input.name, input.description, input.placement, auth.userId],
        )
        .catch(duplicateName);
      const id = rows[0]!.id;
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'catalog.aisle_created', { aisleId: id, after: input }),
      );
      const created = await client.query<AisleRow>(`${AISLE_SELECT} WHERE a.id = $1`, [id]);
      return toView(created.rows[0]!);
    });
  }

  /**
   * Modifie un rayon. Renommé, son nouveau nom devient l'emplacement de ses produits (zone
   * d'inventaire) : refusé si un inventaire en cours porte sur l'ancien ou le nouveau nom.
   */
  async update(auth: AuthContext, id: string, input: AisleInput): Promise<AisleView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const before = await client.query<{
        name: string;
        description: string | null;
        placement: string | null;
      }>(`SELECT name, description, placement FROM aisles WHERE id = $1 FOR UPDATE`, [id]);
      const b = before.rows[0];
      if (!b) throw new NotFoundError('Rayon introuvable');
      let productsRelabelled = 0;
      if (b.name !== input.name) {
        await assertLocationsNotFrozen(client, [b.name, input.name]);
      }
      await client
        .query(
          `UPDATE aisles SET name = $2, description = $3, placement = $4,
             updated_at = now(), updated_by = $5
           WHERE id = $1`,
          [id, input.name, input.description, input.placement, auth.userId],
        )
        .catch(duplicateName);
      if (b.name !== input.name) {
        // Seul le libellé d'emplacement change : aucune quantité, aucun mouvement de stock.
        const res = await client.query(
          `UPDATE products SET location = $2 WHERE aisle_id = $1 AND location IS DISTINCT FROM $2`,
          [id, input.name],
        );
        productsRelabelled = res.rowCount ?? 0;
      }
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'catalog.aisle_updated', {
          aisleId: id,
          before: b,
          after: input,
          productsRelabelled,
        }),
      );
      const after = await client.query<AisleRow>(`${AISLE_SELECT} WHERE a.id = $1`, [id]);
      return toView(after.rows[0]!);
    });
  }

  /**
   * Désactive ou réactive un rayon. Désactivé, il n'est plus proposé pour de nouveaux produits ;
   * ses produits, son nom et son historique sont conservés tels quels.
   */
  async setStatus(auth: AuthContext, id: string, status: AisleStatus): Promise<AisleView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const res = await client.query(
        `UPDATE aisles SET status = $2, updated_at = now(), updated_by = $3
         WHERE id = $1 AND status <> $2`,
        [id, status, auth.userId],
      );
      if (!res.rowCount) {
        const exists = await client.query(`SELECT 1 FROM aisles WHERE id = $1`, [id]);
        if (!exists.rowCount) throw new NotFoundError('Rayon introuvable');
        throw new ConflictError(
          status === 'archived' ? 'Ce rayon est déjà désactivé' : 'Ce rayon est déjà actif',
        );
      }
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(
          auth,
          status === 'archived' ? 'catalog.aisle_archived' : 'catalog.aisle_reactivated',
          { aisleId: id },
        ),
      );
      const after = await client.query<AisleRow>(`${AISLE_SELECT} WHERE a.id = $1`, [id]);
      return toView(after.rows[0]!);
    });
  }

  /**
   * Tableau de bord des rayons : produits actifs, ruptures, produits sous le seuil d'alerte,
   * péremptions proches et lots périmés, calculés depuis les mouvements (vue lot_balances).
   * Dernière ligne : les produits sans rayon, s'il y en a.
   */
  async overview(auth: AuthContext): Promise<AisleOverview[]> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<{
        aisle_id: string | null;
        name: string | null;
        status: AisleStatus | null;
        products: string;
        out_of_stock: string;
        below: string;
        soon: string;
        expired: string;
      }>(
        `WITH s AS (
           SELECT product_id,
                  sum(quantity) FILTER (WHERE expires_on >= $1::date) AS usable,
                  sum(quantity) FILTER (WHERE expires_on < $1::date) AS expired,
                  sum(quantity) FILTER (WHERE expires_on >= $1::date
                                          AND expires_on <= $1::date + $2::int) AS soon
           FROM lot_balances GROUP BY product_id
         ), p AS (
           SELECT p.aisle_id, p.min_stock, coalesce(s.usable, 0) AS usable,
                  coalesce(s.expired, 0) AS expired, coalesce(s.soon, 0) AS soon
           FROM products p LEFT JOIN s ON s.product_id = p.id
           WHERE p.status = 'active'
         )
         SELECT a.id AS aisle_id, a.name, a.status,
                count(p.aisle_id) AS products,
                count(*) FILTER (WHERE p.aisle_id IS NOT NULL AND p.usable <= 0) AS out_of_stock,
                count(*) FILTER (WHERE p.usable > 0 AND p.usable <= p.min_stock) AS below,
                count(*) FILTER (WHERE p.soon > 0) AS soon,
                count(*) FILTER (WHERE p.expired > 0) AS expired
         FROM aisles a LEFT JOIN p ON p.aisle_id = a.id
         GROUP BY a.id, a.name, a.status
         UNION ALL
         SELECT NULL, NULL, NULL, count(*),
                count(*) FILTER (WHERE p.usable <= 0),
                count(*) FILTER (WHERE p.usable > 0 AND p.usable <= p.min_stock),
                count(*) FILTER (WHERE p.soon > 0),
                count(*) FILTER (WHERE p.expired > 0)
         FROM p WHERE p.aisle_id IS NULL
         HAVING count(*) > 0`,
        [dakarToday(), DEFAULT_EXPIRY_WARNING_DAYS],
      );
      return rows
        .map((r) => ({
          aisleId: r.aisle_id,
          name: r.name ?? 'Sans rayon',
          status: r.status,
          products: Number(r.products),
          outOfStock: Number(r.out_of_stock),
          belowThreshold: Number(r.below),
          expiringSoon: Number(r.soon),
          expired: Number(r.expired),
        }))
        .sort((x, y) => {
          // Rayons actifs, puis désactivés, puis « Sans rayon » ; par nom.
          const rank = (o: AisleOverview) =>
            o.aisleId === null ? 2 : o.status === 'archived' ? 1 : 0;
          return rank(x) - rank(y) || x.name.localeCompare(y.name, 'fr');
        });
    });
  }
}
