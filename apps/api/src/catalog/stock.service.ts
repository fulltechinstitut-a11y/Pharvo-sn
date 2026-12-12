import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  dakarToday,
  DEFAULT_EXPIRY_WARNING_DAYS,
  expiryStatus,
  MOVEMENT_RULES,
  quantityMatchesDirection,
  type ExpiryStatus,
  type LotInput,
  type MovementInput,
  type MovementType,
} from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';

export interface MovementView {
  id: string;
  operationId: string;
  at: string;
  type: MovementType;
  quantity: number;
  productId: string;
  productName: string;
  lotId: string;
  lotNumber: string;
  expiresOn: string;
  authorName: string;
  reason: string | null;
}

export interface StockAlertLot {
  productId: string;
  productName: string;
  lotId: string;
  lotNumber: string;
  expiresOn: string;
  quantity: number;
  expiry: ExpiryStatus;
}

export interface StockOverview {
  today: string;
  warningDays: number;
  activeProducts: number;
  lowStockProducts: number;
  /** Produits au-dessus de leur stock maximum (F-05). */
  overStockProducts: number;
  expiringLots: number;
  expiredLots: number;
  /** Lots en stock périmés ou proches de la péremption, du plus urgent au moins urgent. */
  alertLots: StockAlertLot[];
}

export interface RecordedMovement {
  operationId: string;
  movements: { lotId: string; quantity: number; balanceAfter: number }[];
}

const isoDay = (d: Date | string): string =>
  typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10);

/**
 * Lots et mouvements de stock (PRD Epic F).
 * Aucun solde n'est saisi : chaque entrée ou sortie est un mouvement typé, rattaché à une
 * opération du journal, avec son auteur et, si la règle l'exige, son motif.
 */
@Injectable()
export class StockService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
  ) {}

  /**
   * Crée un lot ; si `openingQuantity` est fourni, enregistre dans la même transaction la reprise
   * du stock présent à la mise en service.
   */
  async createLot(
    auth: AuthContext,
    input: LotInput,
    openingQuantity?: number,
  ): Promise<{ lotId: string; opening: RecordedMovement | null }> {
    const today = dakarToday();
    if (openingQuantity !== undefined && expiryStatus(input.expiresOn, today) === 'expired') {
      throw new ValidationError('Un lot déjà périmé ne peut pas être repris en stock');
    }
    return this.db.withTenant(auth.tenantId, async (client) => {
      const product = await client.query(
        `SELECT 1 FROM products WHERE id = $1 AND status = 'active'`,
        [input.productId],
      );
      if (!product.rowCount) throw new NotFoundError('Produit introuvable ou archivé');
      const lotId = randomUUID();
      const op = governanceOp(auth, 'stock.lot_created', {
        productId: input.productId,
        lotId,
        lotNumber: input.lotNumber,
        expiresOn: input.expiresOn,
        purchasePriceXof: input.purchasePriceXof,
        supplierName: input.supplierName,
        receptionRef: input.receptionRef,
      });
      await this.journal.appendWith(client, auth.tenantId, op);
      await client
        .query(
          `INSERT INTO lots (id, tenant_id, product_id, lot_number, expires_on, purchase_price_xof,
             supplier_name, reception_ref, created_by, operation_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            lotId,
            auth.tenantId,
            input.productId,
            input.lotNumber,
            input.expiresOn,
            input.purchasePriceXof,
            input.supplierName || null,
            input.receptionRef || null,
            auth.userId,
            op.id,
          ],
        )
        .catch((err: { code?: string }) => {
          if (err.code === '23505') {
            throw new ConflictError('Ce lot existe déjà pour ce produit (même numéro et date)');
          }
          throw err;
        });
      const opening =
        openingQuantity === undefined
          ? null
          : await this.recordWith(client, auth, {
              type: 'opening',
              reason: null,
              lines: [{ lotId, quantity: openingQuantity }],
            });
      return { lotId, opening };
    });
  }

  /** Enregistre un mouvement saisi dans le back-office (reprise, casse, péremption, régularisation). */
  async record(auth: AuthContext, input: MovementInput): Promise<RecordedMovement> {
    const rule = MOVEMENT_RULES[input.type];
    if (!rule.manual) {
      throw new ValidationError(`« ${rule.label} » ne se saisit pas manuellement`);
    }
    return this.db.withTenant(auth.tenantId, (client) => this.recordWith(client, auth, input));
  }

  /**
   * Écrit le mouvement dans la transaction de l'appelant. `review` : mouvement validé par une
   * autre personne (S9, ADR-0022) — l'auteur du mouvement reste le demandeur.
   */
  async recordWith(
    client: PoolClient,
    auth: AuthContext,
    input: MovementInput,
    review?: { requestId: string; requestedBy: string },
  ): Promise<RecordedMovement> {
    const { reason, lots: byId } = await this.checkWith(client, input);

    const op = governanceOp(
      auth,
      'stock.movement',
      {
        movementType: input.type,
        lines: input.lines.map((l) => ({
          lotId: l.lotId,
          productId: byId.get(l.lotId)!.product_id,
          quantity: l.quantity,
        })),
        ...(review
          ? {
              requestId: review.requestId,
              requestedBy: review.requestedBy,
              validatedBy: auth.userId,
            }
          : {}),
      },
      reason,
    );
    await this.journal.appendWith(client, auth.tenantId, op);
    for (const line of input.lines) {
      await client.query(
        `INSERT INTO stock_movements (tenant_id, operation_id, lot_id, product_id, type, quantity,
           created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          auth.tenantId,
          op.id,
          line.lotId,
          byId.get(line.lotId)!.product_id,
          input.type,
          line.quantity,
          review?.requestedBy ?? auth.userId,
        ],
      );
    }
    const running = new Map<string, number>();
    return {
      operationId: op.id,
      movements: input.lines.map((l) => {
        const start = running.get(l.lotId) ?? Number(byId.get(l.lotId)!.quantity);
        const balanceAfter = start + l.quantity;
        running.set(l.lotId, balanceAfter);
        return { lotId: l.lotId, quantity: l.quantity, balanceAfter };
      }),
    };
  }

  /**
   * Contrôle un mouvement (motif, sens, lot périmé, stock suffisant) et verrouille ses lots,
   * sans rien écrire. Renvoie le motif nettoyé et les lots concernés.
   */
  async checkWith(
    client: PoolClient,
    input: MovementInput,
  ): Promise<{
    reason: string | null;
    lots: Map<string, { product_id: string; lot_number: string; quantity: string }>;
  }> {
    const rule = MOVEMENT_RULES[input.type];
    const reason = input.reason?.trim() || null;
    if (rule.reasonRequired && (!reason || reason.length < 3)) {
      throw new ValidationError(`Un motif est obligatoire pour « ${rule.label} »`);
    }
    for (const line of input.lines) {
      if (!quantityMatchesDirection(input.type, line.quantity)) {
        throw new ValidationError(
          rule.direction === 'in'
            ? `« ${rule.label} » : la quantité doit être positive`
            : rule.direction === 'out'
              ? `« ${rule.label} » : la quantité doit être négative (sortie)`
              : `« ${rule.label} » : quantité entière non nulle attendue`,
        );
      }
    }

    // Verrou par lot, dans un ordre stable pour éviter les interblocages entre postes.
    const lotIds = [...new Set(input.lines.map((l) => l.lotId))].sort();
    for (const lotId of lotIds) {
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [lotId]);
    }
    const { rows: lots } = await client.query<{
      lot_id: string;
      product_id: string;
      expires_on: Date | string;
      quantity: string;
      lot_number: string;
    }>(
      `SELECT lot_id, product_id, expires_on, quantity, lot_number FROM lot_balances
       WHERE lot_id = ANY($1::uuid[])`,
      [lotIds],
    );
    const byId = new Map(lots.map((l) => [l.lot_id, l]));
    const today = dakarToday();
    const balances = new Map<string, number>();
    for (const line of input.lines) {
      const lot = byId.get(line.lotId);
      if (!lot) throw new NotFoundError('Lot introuvable');
      const expired = expiryStatus(isoDay(lot.expires_on), today) === 'expired';
      if (expired && line.quantity > 0) {
        throw new ValidationError(`Le lot ${lot.lot_number} est périmé : aucune entrée possible`);
      }
      if (expired && !rule.allowedOnExpiredLot) {
        throw new ValidationError(
          `Le lot ${lot.lot_number} est périmé : utiliser « Retrait de lot périmé »`,
        );
      }
      const before = balances.get(line.lotId) ?? Number(lot.quantity);
      const after = before + line.quantity;
      if (after < 0) {
        throw new ConflictError(
          `Stock insuffisant sur le lot ${lot.lot_number} : ${before} disponible(s)`,
        );
      }
      balances.set(line.lotId, after);
    }
    return { reason, lots: byId };
  }

  async movements(
    auth: AuthContext,
    filter: { productId?: string | undefined; type?: MovementType | undefined; limit?: number },
  ): Promise<MovementView[]> {
    const params: unknown[] = [];
    const where: string[] = [];
    if (filter.productId) {
      params.push(filter.productId);
      where.push(`m.product_id = $${params.length}`);
    }
    if (filter.type) {
      params.push(filter.type);
      where.push(`m.type = $${params.length}`);
    }
    params.push(Math.min(filter.limit ?? 100, 500));
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<{
        id: string;
        operation_id: string;
        created_at: Date;
        type: MovementType;
        quantity: number;
        product_id: string;
        product_name: string;
        lot_id: string;
        lot_number: string;
        expires_on: Date | string;
        author_name: string;
        reason: string | null;
      }>(
        `SELECT m.id, m.operation_id, m.created_at, m.type, m.quantity, m.product_id,
                p.name AS product_name, m.lot_id, l.lot_number, l.expires_on,
                u.full_name AS author_name, o.reason
         FROM stock_movements m
         JOIN products p ON p.id = m.product_id
         JOIN lots l ON l.id = m.lot_id
         JOIN users u ON u.id = m.created_by
         JOIN operations o ON o.id = m.operation_id
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY m.created_at DESC, m.id
         LIMIT $${params.length}`,
        params,
      );
      return rows.map((r) => ({
        id: r.id,
        operationId: r.operation_id,
        at: r.created_at.toISOString(),
        type: r.type,
        quantity: r.quantity,
        productId: r.product_id,
        productName: r.product_name,
        lotId: r.lot_id,
        lotNumber: r.lot_number,
        expiresOn: isoDay(r.expires_on),
        authorName: r.author_name,
        reason: r.reason,
      }));
    });
  }

  /** Vue d'ensemble : ruptures, lots proches de la péremption et lots périmés encore en stock. */
  async overview(auth: AuthContext): Promise<StockOverview> {
    const today = dakarToday();
    const warn = DEFAULT_EXPIRY_WARNING_DAYS;
    return this.db.withTenant(auth.tenantId, async (client) => {
      const counts = await client.query<{ active: string; low: string; over: string }>(
        `SELECT count(*) AS active,
           count(*) FILTER (WHERE coalesce(s.usable, 0) <= p.min_stock) AS low,
           count(*) FILTER (WHERE p.max_stock IS NOT NULL
                              AND coalesce(s.usable, 0) > p.max_stock) AS over
         FROM products p
         LEFT JOIN (SELECT product_id, sum(quantity) FILTER (WHERE expires_on >= $1::date) AS usable
                    FROM lot_balances GROUP BY product_id) s ON s.product_id = p.id
         WHERE p.status = 'active'`,
        [today],
      );
      const { rows } = await client.query<{
        product_id: string;
        product_name: string;
        lot_id: string;
        lot_number: string;
        expires_on: Date | string;
        quantity: string;
      }>(
        `SELECT b.product_id, p.name AS product_name, b.lot_id, b.lot_number, b.expires_on,
                b.quantity
         FROM lot_balances b JOIN products p ON p.id = b.product_id
         WHERE b.quantity > 0 AND b.expires_on <= $1::date + $2::int
         ORDER BY b.expires_on, p.name
         LIMIT 200`,
        [today, warn],
      );
      const alertLots = rows.map((r) => {
        const expiresOn = isoDay(r.expires_on);
        return {
          productId: r.product_id,
          productName: r.product_name,
          lotId: r.lot_id,
          lotNumber: r.lot_number,
          expiresOn,
          quantity: Number(r.quantity),
          expiry: expiryStatus(expiresOn, today, warn),
        };
      });
      return {
        today,
        warningDays: warn,
        activeProducts: Number(counts.rows[0]!.active),
        lowStockProducts: Number(counts.rows[0]!.low),
        overStockProducts: Number(counts.rows[0]!.over),
        expiringLots: alertLots.filter((l) => l.expiry === 'soon').length,
        expiredLots: alertLots.filter((l) => l.expiry === 'expired').length,
        alertLots,
      };
    });
  }
}
