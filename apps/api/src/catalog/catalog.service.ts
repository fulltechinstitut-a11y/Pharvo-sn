import { Injectable } from '@nestjs/common';
import {
  dakarToday,
  DEFAULT_EXPIRY_WARNING_DAYS,
  expiryStatus,
  regulatorySchema,
  stockThresholdsProblem,
  type ExpiryStatus,
  type ProductInput,
  type Regulatory,
  NO_LOCATION,
} from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';
import { PricingService } from '../pricing/pricing.service';

export interface FamilyView {
  id: string;
  name: string;
  status: 'active' | 'archived';
  productCount: number;
}

export interface StockSummary {
  /** Somme des lots, périmés compris. */
  total: number;
  /** Quantité vendable : lots non périmés. */
  usable: number;
  /** Quantité sur lots périmés, à retirer. */
  expired: number;
  /** Quantité sur lots proches de la péremption. */
  expiringSoon: number;
  /** Première date de péremption parmi les lots non périmés en stock. */
  nearestExpiry: string | null;
}

export interface ProductView {
  id: string;
  name: string;
  presentation: string | null;
  /** Emplacement physique (zone d’inventaire, ADR-0028). */
  location: string | null;
  /** Rayon (ADR-0031) et position facultative dans le rayon. */
  aisleId: string | null;
  aisleName: string | null;
  aisleStatus: 'active' | 'archived' | null;
  shelf: string | null;
  shelfLevel: string | null;
  slot: string | null;
  familyId: string | null;
  familyName: string | null;
  salePriceXof: number;
  minStock: number;
  maxStock: number | null;
  regulatory: Regulatory;
  status: 'active' | 'archived';
  version: number;
  barcodes: string[];
  stock: StockSummary;
  alerts: { lowStock: boolean; overStock: boolean; expiringSoon: boolean; expired: boolean };
  updatedAt: string;
}

export interface LotView {
  id: string;
  lotNumber: string;
  expiresOn: string;
  quantity: number;
  expiry: ExpiryStatus;
  purchasePriceXof: number | null;
  supplierName: string | null;
  receptionRef: string | null;
  createdAt: string;
  createdByName: string;
}

export interface ProductDetail extends ProductView {
  lots: LotView[];
}

export interface HistoryEntry {
  at: string;
  operationId: string;
  type: string;
  authorName: string;
  reason: string | null;
  /** Détail selon le type : mouvement (lot, quantité), modification (avant / après)… */
  detail: Record<string, unknown>;
}

export interface ProductFilter {
  q?: string | undefined;
  familyId?: string | undefined;
  /** Identifiant de rayon, ou 'none' : produits sans rayon. */
  aisleId?: string | undefined;
  status?: 'active' | 'archived' | 'all' | undefined;
  alert?: 'low' | 'over' | 'soon' | 'expired' | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

interface ProductRow {
  id: string;
  name: string;
  presentation: string | null;
  location: string | null;
  aisle_id: string | null;
  aisle_name: string | null;
  aisle_status: 'active' | 'archived' | null;
  shelf: string | null;
  shelf_level: string | null;
  slot: string | null;
  family_id: string | null;
  family_name: string | null;
  sale_price_xof: string;
  min_stock: number;
  max_stock: number | null;
  regulatory: unknown;
  status: 'active' | 'archived';
  version: number;
  barcodes: string[] | null;
  total: string;
  usable: string;
  expired: string;
  soon: string;
  nearest: Date | string | null;
  updated_at: Date;
}

const isoDay = (d: Date | string | null): string | null =>
  d === null ? null : typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10);

/**
 * Projection du stock par produit, calculée depuis les mouvements (vue lot_balances).
 * $1 = date du jour (Dakar), $2 = seuil d'alerte de péremption en jours.
 */
const PRODUCT_SELECT = `
  SELECT p.id, p.name, p.presentation, p.location, p.aisle_id, a.name AS aisle_name,
         a.status AS aisle_status, p.shelf, p.shelf_level, p.slot, p.family_id, f.name AS family_name, p.sale_price_xof,
         p.min_stock, p.max_stock, p.regulatory, p.status, p.version, p.updated_at,
         (SELECT array_agg(b.code ORDER BY b.created_at) FROM product_barcodes b
            WHERE b.product_id = p.id AND b.removed_at IS NULL) AS barcodes,
         coalesce(s.total, 0) AS total, coalesce(s.usable, 0) AS usable,
         coalesce(s.expired, 0) AS expired, coalesce(s.soon, 0) AS soon, s.nearest
  FROM products p
  LEFT JOIN product_families f ON f.id = p.family_id
  LEFT JOIN aisles a ON a.id = p.aisle_id
  LEFT JOIN (
    SELECT product_id,
           sum(quantity) AS total,
           sum(quantity) FILTER (WHERE expires_on >= $1::date) AS usable,
           sum(quantity) FILTER (WHERE expires_on < $1::date) AS expired,
           sum(quantity) FILTER (WHERE expires_on >= $1::date
                                   AND expires_on <= $1::date + $2::int) AS soon,
           min(expires_on) FILTER (WHERE expires_on >= $1::date AND quantity > 0) AS nearest
    FROM lot_balances GROUP BY product_id
  ) s ON s.product_id = p.id`;

function toProduct(r: ProductRow): ProductView {
  const usable = Number(r.usable);
  const expired = Number(r.expired);
  const soon = Number(r.soon);
  return {
    id: r.id,
    name: r.name,
    presentation: r.presentation,
    location: r.location,
    aisleId: r.aisle_id,
    aisleName: r.aisle_name,
    aisleStatus: r.aisle_status,
    shelf: r.shelf,
    shelfLevel: r.shelf_level,
    slot: r.slot,
    familyId: r.family_id,
    familyName: r.family_name,
    salePriceXof: Number(r.sale_price_xof),
    minStock: r.min_stock,
    maxStock: r.max_stock,
    regulatory: regulatorySchema.safeParse(r.regulatory).data ?? regulatorySchema.parse({}),
    status: r.status,
    version: r.version,
    barcodes: r.barcodes ?? [],
    stock: {
      total: Number(r.total),
      usable,
      expired,
      expiringSoon: soon,
      nearestExpiry: isoDay(r.nearest),
    },
    alerts: {
      lowStock: r.status === 'active' && usable <= r.min_stock,
      overStock: r.status === 'active' && r.max_stock !== null && usable > r.max_stock,
      expiringSoon: soon > 0,
      expired: expired > 0,
    },
    updatedAt: r.updated_at.toISOString(),
  };
}

const PG_UNIQUE = '23505';

/**
 * Catalogue produits (F-01) et historique produit (F-08).
 * Chaque création ou modification est écrite au journal, avec l'état avant / après et le motif.
 * Rien n'est supprimé : un produit s'archive, un code-barres se retire.
 */
@Injectable()
export class CatalogService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
    private readonly pricing: PricingService,
  ) {}

  // --- Familles ----------------------------------------------------------------------------

  async families(auth: AuthContext): Promise<FamilyView[]> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<{
        id: string;
        name: string;
        status: 'active' | 'archived';
        n: string;
      }>(
        `SELECT f.id, f.name, f.status,
           (SELECT count(*) FROM products p WHERE p.family_id = f.id AND p.status = 'active') AS n
         FROM product_families f ORDER BY f.status, lower(f.name)`,
      );
      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        status: r.status,
        productCount: Number(r.n),
      }));
    });
  }

  async createFamily(auth: AuthContext, name: string): Promise<FamilyView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client
        .query<{ id: string }>(
          `INSERT INTO product_families (tenant_id, name, created_by) VALUES ($1, $2, $3)
           RETURNING id`,
          [auth.tenantId, name.trim(), auth.userId],
        )
        .catch(duplicate('Une famille active porte déjà ce nom'));
      const id = rows[0]!.id;
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'catalog.family_created', { familyId: id, name: name.trim() }),
      );
      return { id, name: name.trim(), status: 'active', productCount: 0 };
    });
  }

  async renameFamily(auth: AuthContext, id: string, name: string): Promise<void> {
    await this.db.withTenant(auth.tenantId, async (client) => {
      const before = await client.query<{ name: string }>(
        `SELECT name FROM product_families WHERE id = $1 AND status = 'active' FOR UPDATE`,
        [id],
      );
      if (!before.rows[0]) throw new NotFoundError('Famille introuvable');
      await client
        .query(`UPDATE product_families SET name = $2 WHERE id = $1`, [id, name.trim()])
        .catch(duplicate('Une famille active porte déjà ce nom'));
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'catalog.family_renamed', {
          familyId: id,
          before: before.rows[0].name,
          after: name.trim(),
        }),
      );
    });
  }

  async archiveFamily(auth: AuthContext, id: string): Promise<void> {
    await this.db.withTenant(auth.tenantId, async (client) => {
      const used = await client.query(
        `SELECT 1 FROM products WHERE family_id = $1 AND status = 'active' LIMIT 1`,
        [id],
      );
      if (used.rowCount) {
        throw new ConflictError('Des produits actifs utilisent encore cette famille');
      }
      const res = await client.query(
        `UPDATE product_families SET status = 'archived' WHERE id = $1 AND status = 'active'`,
        [id],
      );
      if (!res.rowCount) throw new NotFoundError('Famille introuvable');
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'catalog.family_archived', { familyId: id }),
      );
    });
  }

  // --- Produits ----------------------------------------------------------------------------

  async list(auth: AuthContext, filter: ProductFilter = {}): Promise<ProductView[]> {
    const today = dakarToday();
    const params: unknown[] = [today, DEFAULT_EXPIRY_WARNING_DAYS];
    const where: string[] = [];
    const status = filter.status ?? 'active';
    if (status !== 'all') {
      params.push(status);
      where.push(`p.status = $${params.length}`);
    }
    if (filter.familyId) {
      params.push(filter.familyId);
      where.push(`p.family_id = $${params.length}`);
    }
    if (filter.aisleId === 'none') where.push('p.aisle_id IS NULL');
    else if (filter.aisleId) {
      params.push(filter.aisleId);
      where.push(`p.aisle_id = $${params.length}`);
    }
    const q = filter.q?.trim();
    if (q) {
      params.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`, q);
      const like = params.length - 1;
      where.push(`(p.name ILIKE $${like} OR p.presentation ILIKE $${like}
        OR EXISTS (SELECT 1 FROM product_barcodes b WHERE b.product_id = p.id
                   AND b.removed_at IS NULL AND b.code = $${params.length}))`);
    }
    if (filter.alert === 'low') where.push(`coalesce(s.usable, 0) <= p.min_stock`);
    if (filter.alert === 'over') {
      where.push(`p.max_stock IS NOT NULL AND coalesce(s.usable, 0) > p.max_stock`);
    }
    if (filter.alert === 'soon') where.push(`coalesce(s.soon, 0) > 0`);
    if (filter.alert === 'expired') where.push(`coalesce(s.expired, 0) > 0`);
    params.push(Math.min(filter.limit ?? 100, 500), filter.offset ?? 0);
    const sql = `${PRODUCT_SELECT}
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY p.status, lower(p.name), p.id
      LIMIT $${params.length - 1} OFFSET $${params.length}`;
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<ProductRow>(sql, params);
      return rows.map(toProduct);
    });
  }

  async get(auth: AuthContext, id: string): Promise<ProductDetail> {
    return this.db.withTenant(auth.tenantId, (client) => this.getWith(client, id));
  }

  async getWith(client: PoolClient, id: string): Promise<ProductDetail> {
    const today = dakarToday();
    const { rows } = await client.query<ProductRow>(`${PRODUCT_SELECT} WHERE p.id = $3`, [
      today,
      DEFAULT_EXPIRY_WARNING_DAYS,
      id,
    ]);
    if (!rows[0]) throw new NotFoundError('Produit introuvable');
    const lots = await client.query<{
      id: string;
      lot_number: string;
      expires_on: Date | string;
      quantity: string;
      purchase_price_xof: string | null;
      supplier_name: string | null;
      reception_ref: string | null;
      created_at: Date;
      created_by_name: string;
    }>(
      `SELECT l.id, l.lot_number, l.expires_on, b.quantity, l.purchase_price_xof,
              l.supplier_name, l.reception_ref, l.created_at, u.full_name AS created_by_name
       FROM lots l JOIN lot_balances b ON b.lot_id = l.id
       JOIN users u ON u.id = l.created_by
       WHERE l.product_id = $1
       ORDER BY (b.quantity > 0) DESC, l.expires_on, l.lot_number`,
      [id],
    );
    return {
      ...toProduct(rows[0]),
      lots: lots.rows.map((l) => {
        const expiresOn = isoDay(l.expires_on)!;
        return {
          id: l.id,
          lotNumber: l.lot_number,
          expiresOn,
          quantity: Number(l.quantity),
          expiry: expiryStatus(expiresOn, today),
          purchasePriceXof: l.purchase_price_xof === null ? null : Number(l.purchase_price_xof),
          supplierName: l.supplier_name,
          receptionRef: l.reception_ref,
          createdAt: l.created_at.toISOString(),
          createdByName: l.created_by_name,
        };
      }),
    };
  }

  /** Produit actif portant ce code-barres (scan en caisse, S6). */
  async byBarcode(auth: AuthContext, code: string): Promise<ProductDetail> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<{ product_id: string }>(
        `SELECT b.product_id FROM product_barcodes b JOIN products p ON p.id = b.product_id
         WHERE b.code = $1 AND b.removed_at IS NULL AND p.status = 'active'`,
        [code.trim()],
      );
      if (!rows[0]) throw new NotFoundError('Aucun produit ne porte ce code-barres');
      return this.getWith(client, rows[0].product_id);
    });
  }

  async create(auth: AuthContext, input: ProductInput): Promise<ProductDetail> {
    assertThresholds(input);
    return this.db.withTenant(auth.tenantId, async (client) => {
      await this.assertFamily(client, input.familyId);
      input = await withPlacement(client, input, null);
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO products (tenant_id, name, presentation, family_id, sale_price_xof,
           min_stock, max_stock, regulatory, created_by, updated_by, location,
           aisle_id, shelf, shelf_level, slot)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10, $11, $12, $13, $14)
         RETURNING id`,
        [
          auth.tenantId,
          input.name,
          input.presentation || null,
          input.familyId,
          input.salePriceXof,
          input.minStock,
          input.maxStock,
          JSON.stringify(input.regulatory),
          auth.userId,
          input.location,
          input.aisleId,
          input.shelf,
          input.shelfLevel,
          input.slot,
        ],
      );
      const id = rows[0]!.id;
      await this.addBarcodes(client, auth, id, input.barcodes);
      const created = await this.getWith(client, id);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'catalog.product_created', {
          productId: id,
          after: snapshot(created),
        }),
      );
      return created;
    });
  }

  /**
   * Modifie un produit ; avant / après et motif sont écrits au journal.
   * Le changement de prix est une opération sensible : le contrôleur exige la permission dédiée.
   */
  async update(
    auth: AuthContext,
    id: string,
    input: ProductInput,
    reason: string,
  ): Promise<
    ProductDetail & { pendingPriceChange: { requestId: string; newPriceXof: number } | null }
  > {
    assertThresholds(input);
    return this.db.withTenant(auth.tenantId, async (client) => {
      const lock = await client.query(
        `SELECT 1 FROM products WHERE id = $1 AND status = 'active' FOR UPDATE`,
        [id],
      );
      if (!lock.rowCount) throw new NotFoundError('Produit introuvable ou archivé');
      const before = await this.getWith(client, id);
      await this.assertFamily(client, input.familyId);
      // Changer de rayon ne touche qu'au rangement : aucun mouvement de stock n'est écrit.
      input = await withPlacement(client, input, before.aisleId);
      if ((input.location ?? null) !== before.location) {
        await this.assertLocationsNotFrozen(client, [before.location, input.location ?? null]);
      }
      // Changement de prix (ADR-0019) : au-delà du seuil de variation, l'ancien prix reste en
      // vigueur jusqu'à la validation d'une autre personne habilitée.
      let pendingPriceChange: { requestId: string; newPriceXof: number } | null = null;
      if (input.salePriceXof !== before.salePriceXof) {
        const d = await this.pricing.decidePriceChange(
          client,
          auth,
          {
            id,
            name: input.name,
            oldPriceXof: before.salePriceXof,
            newPriceXof: input.salePriceXof,
          },
          reason,
        );
        if (!d.apply) {
          pendingPriceChange = { requestId: d.requestId, newPriceXof: input.salePriceXof };
          input = { ...input, salePriceXof: before.salePriceXof };
        }
      }
      await client.query(
        `UPDATE products SET name = $2, presentation = $3, family_id = $4, sale_price_xof = $5,
           min_stock = $6, max_stock = $7, regulatory = $8, version = version + 1,
           updated_at = now(), updated_by = $9, location = $10,
           aisle_id = $11, shelf = $12, shelf_level = $13, slot = $14
         WHERE id = $1`,
        [
          id,
          input.name,
          input.presentation || null,
          input.familyId,
          input.salePriceXof,
          input.minStock,
          input.maxStock,
          JSON.stringify(input.regulatory),
          auth.userId,
          input.location ?? null,
          input.aisleId,
          input.shelf,
          input.shelfLevel,
          input.slot,
        ],
      );
      const wanted = new Set(input.barcodes);
      const removed = before.barcodes.filter((c) => !wanted.has(c));
      if (removed.length) {
        await client.query(
          `UPDATE product_barcodes SET removed_at = now(), removed_by = $3
           WHERE product_id = $1 AND code = ANY($2) AND removed_at IS NULL`,
          [id, removed, auth.userId],
        );
      }
      await this.addBarcodes(
        client,
        auth,
        id,
        input.barcodes.filter((c) => !before.barcodes.includes(c)),
      );
      const after = await this.getWith(client, id);
      const op = governanceOp(
        auth,
        after.salePriceXof !== before.salePriceXof
          ? 'catalog.price_changed'
          : 'catalog.product_updated',
        {
          productId: id,
          version: after.version,
          before: snapshot(before),
          after: snapshot(after),
        },
        reason,
      );
      await this.journal.appendWith(client, auth.tenantId, op);
      if (after.salePriceXof !== before.salePriceXof) {
        await this.pricing.recordPriceChange(client, auth, {
          opId: op.id,
          productId: id,
          oldPriceXof: before.salePriceXof,
          newPriceXof: after.salePriceXof,
          reason,
          requestedBy: auth.userId,
          validatedBy: null,
          requestId: null,
        });
      }
      return { ...after, pendingPriceChange };
    });
  }

  async archive(auth: AuthContext, id: string, reason: string): Promise<ProductDetail> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const res = await client.query(
        `UPDATE products SET status = 'archived', updated_at = now(), updated_by = $2
         WHERE id = $1 AND status = 'active'`,
        [id, auth.userId],
      );
      if (!res.rowCount) throw new NotFoundError('Produit introuvable ou déjà archivé');
      // Les codes-barres sont libérés pour pouvoir être réutilisés par un autre produit.
      await client.query(
        `UPDATE product_barcodes SET removed_at = now(), removed_by = $2
         WHERE product_id = $1 AND removed_at IS NULL`,
        [id, auth.userId],
      );
      const after = await this.getWith(client, id);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'catalog.product_archived', { productId: id }, reason),
      );
      return after;
    });
  }

  /** Historique complet d'un produit (F-08) : opérations du catalogue et mouvements de stock. */
  async history(auth: AuthContext, id: string, limit = 200): Promise<HistoryEntry[]> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const exists = await client.query(`SELECT 1 FROM products WHERE id = $1`, [id]);
      if (!exists.rowCount) throw new NotFoundError('Produit introuvable');
      const { rows } = await client.query<{
        id: string;
        type: string;
        server_ts: Date;
        reason: string | null;
        payload: Record<string, unknown>;
        author_name: string;
        movements: unknown;
      }>(
        `SELECT o.id, o.type, o.server_ts, o.reason, o.payload, u.full_name AS author_name,
           (SELECT json_agg(json_build_object('lotNumber', l.lot_number,
                    'expiresOn', l.expires_on, 'quantity', m.quantity, 'type', m.type)
                    ORDER BY l.lot_number)
              FROM stock_movements m JOIN lots l ON l.id = m.lot_id
              WHERE m.operation_id = o.id AND m.product_id = $1::uuid) AS movements
         FROM operations o JOIN users u ON u.id = o.author_id
         WHERE o.payload->>'productId' = $1::text
            OR o.id IN (SELECT operation_id FROM stock_movements WHERE product_id = $1::uuid)
         ORDER BY o.seq DESC
         LIMIT $2`,
        [id, Math.min(limit, 500)],
      );
      return rows.map((r) => ({
        at: r.server_ts.toISOString(),
        operationId: r.id,
        type: r.type,
        authorName: r.author_name,
        reason: r.reason,
        detail: r.movements
          ? { ...r.payload, movements: r.movements }
          : (r.payload as Record<string, unknown>),
      }));
    });
  }

  // --- Interne -----------------------------------------------------------------------------

  /** Un produit d'une zone en cours d'inventaire ne change pas d'emplacement (ADR-0028). */
  private async assertLocationsNotFrozen(
    client: PoolClient,
    locations: (string | null)[],
  ): Promise<void> {
    await assertLocationsNotFrozen(client, locations);
  }

  private async assertFamily(client: PoolClient, familyId: string | null): Promise<void> {
    if (!familyId) return;
    const { rowCount } = await client.query(
      `SELECT 1 FROM product_families WHERE id = $1 AND status = 'active'`,
      [familyId],
    );
    if (!rowCount) throw new ValidationError('Famille inconnue ou archivée');
  }

  private async addBarcodes(
    client: PoolClient,
    auth: AuthContext,
    productId: string,
    codes: readonly string[],
  ): Promise<void> {
    const unique = [...new Set(codes)];
    for (const code of unique) {
      await client
        .query(
          `INSERT INTO product_barcodes (tenant_id, product_id, code, created_by)
           VALUES ($1, $2, $3, $4)`,
          [auth.tenantId, productId, code, auth.userId],
        )
        .catch(duplicate(`Le code-barres ${code} est déjà attribué à un autre produit`));
    }
  }
}

/** Emplacements (avant / après) qu'un inventaire en cours gèle : le produit ne peut pas changer de zone. */
const FROZEN_LOCATION_SQL = `
  SELECT c.label FROM inventory_campaigns c
  WHERE NOT EXISTS (SELECT 1 FROM inventory_closures x WHERE x.campaign_id = c.id)
    AND (c.locations IS NULL OR c.locations && $1::text[])
  LIMIT 1`;

/** Refuse tout changement d'emplacement touchant une zone en cours d'inventaire (ADR-0028). */
export async function assertLocationsNotFrozen(
  client: PoolClient,
  locations: (string | null)[],
): Promise<void> {
  const { rows } = await client.query<{ label: string }>(FROZEN_LOCATION_SQL, [
    locations.map((l) => l ?? NO_LOCATION),
  ]);
  if (rows[0]) {
    throw new ConflictError(
      `Inventaire « ${rows[0].label} » en cours : l’emplacement du produit ne peut pas changer avant sa clôture`,
    );
  }
}

/**
 * Rangement du produit (ADR-0031). Avec un rayon, son nom devient l'emplacement (zone
 * d'inventaire) ; un rayon désactivé n'est accepté que s'il était déjà celui du produit.
 * Sans rayon, l'emplacement libre reste possible, sans étagère, niveau ni emplacement.
 */
async function withPlacement(
  client: PoolClient,
  input: ProductInput,
  currentAisleId: string | null,
): Promise<ProductInput> {
  if (!input.aisleId) {
    if (input.shelf || input.shelfLevel || input.slot) {
      throw new ValidationError(
        'Choisissez un rayon pour indiquer l’étagère, le niveau ou l’emplacement',
      );
    }
    return { ...input, aisleId: null };
  }
  const { rows } = await client.query<{ name: string; status: 'active' | 'archived' }>(
    `SELECT name, status FROM aisles WHERE id = $1`,
    [input.aisleId],
  );
  const aisle = rows[0];
  if (!aisle) throw new ValidationError('Rayon inconnu');
  if (aisle.status !== 'active' && input.aisleId !== currentAisleId) {
    throw new ValidationError('Ce rayon est désactivé : réactivez-le ou choisissez-en un autre');
  }
  return { ...input, location: aisle.name };
}

function assertThresholds(input: ProductInput): void {
  const problem = stockThresholdsProblem(input);
  if (problem) throw new ValidationError(problem);
}

function snapshot(p: ProductView): Record<string, unknown> {
  return {
    name: p.name,
    presentation: p.presentation,
    location: p.location,
    aisleId: p.aisleId,
    shelf: p.shelf,
    shelfLevel: p.shelfLevel,
    slot: p.slot,
    familyId: p.familyId,
    salePriceXof: p.salePriceXof,
    minStock: p.minStock,
    maxStock: p.maxStock,
    barcodes: p.barcodes,
    regulatory: p.regulatory,
  };
}

function duplicate(message: string) {
  return (err: { code?: string }): never => {
    if (err.code === PG_UNIQUE) throw new ConflictError(message);
    throw err;
  };
}
