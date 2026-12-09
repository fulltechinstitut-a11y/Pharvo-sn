import { Injectable } from '@nestjs/common';
import type { SupplierReturnInput } from '@pharvo/domain';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';

export interface SupplierReturnView {
  id: string;
  supplierId: string;
  supplierName: string;
  returnRef: string | null;
  reason: string;
  operationId: string;
  createdAt: string;
  createdByName: string;
  lines: {
    lotId: string;
    lotNumber: string;
    expiresOn: string;
    productId: string;
    productName: string;
    /** Quantité retournée (positive). */
    quantity: number;
  }[];
}

/**
 * Retours fournisseurs (F-07) : un bon de retour sort des quantités de lots précis, avec motif.
 * Un lot périmé peut être retourné (c'est souvent la raison du retour). Le stock d'un lot ne
 * devient jamais négatif : contrôle applicatif sous verrou, puis invariant en base.
 */
@Injectable()
export class SupplierReturnsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
  ) {}

  async list(
    auth: AuthContext,
    filter: { supplierId?: string | undefined; limit?: number } = {},
  ): Promise<SupplierReturnView[]> {
    const params: unknown[] = [];
    let where = '';
    if (filter.supplierId) {
      params.push(filter.supplierId);
      where = `WHERE sr.supplier_id = $1`;
    }
    params.push(Math.min(filter.limit ?? 100, 500));
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<{
        id: string;
        supplier_id: string;
        supplier_name: string;
        return_ref: string | null;
        reason: string;
        operation_id: string;
        created_at: Date;
        created_by_name: string;
      }>(
        `SELECT sr.id, sr.supplier_id, s.name AS supplier_name, sr.return_ref, sr.reason,
                sr.operation_id, sr.created_at, u.full_name AS created_by_name
         FROM supplier_returns sr
         JOIN suppliers s ON s.id = sr.supplier_id
         JOIN users u ON u.id = sr.created_by
         ${where}
         ORDER BY sr.created_at DESC, sr.id
         LIMIT $${params.length}`,
        params,
      );
      if (!rows.length) return [];
      const { rows: lines } = await client.query<{
        operation_id: string;
        lot_id: string;
        lot_number: string;
        expires_on: string;
        product_id: string;
        product_name: string;
        quantity: number;
      }>(
        `SELECT m.operation_id, m.lot_id, l.lot_number, l.expires_on, m.product_id,
                p.name AS product_name, m.quantity
         FROM stock_movements m
         JOIN lots l ON l.id = m.lot_id
         JOIN products p ON p.id = m.product_id
         WHERE m.operation_id = ANY($1::uuid[]) AND m.type = 'supplier_return'
         ORDER BY p.name, l.expires_on`,
        [rows.map((r) => r.operation_id)],
      );
      return rows.map((r) => ({
        id: r.id,
        supplierId: r.supplier_id,
        supplierName: r.supplier_name,
        returnRef: r.return_ref,
        reason: r.reason,
        operationId: r.operation_id,
        createdAt: r.created_at.toISOString(),
        createdByName: r.created_by_name,
        lines: lines
          .filter((l) => l.operation_id === r.operation_id)
          .map((l) => ({
            lotId: l.lot_id,
            lotNumber: l.lot_number,
            expiresOn: l.expires_on,
            productId: l.product_id,
            productName: l.product_name,
            quantity: -l.quantity,
          })),
      }));
    });
  }

  async create(auth: AuthContext, input: SupplierReturnInput): Promise<SupplierReturnView> {
    const reason = input.reason.trim();
    const id = await this.db.withTenant(auth.tenantId, async (client) => {
      const supplier = await client.query(
        `SELECT 1 FROM suppliers WHERE id = $1 AND status = 'active'`,
        [input.supplierId],
      );
      if (!supplier.rowCount) throw new ValidationError('Fournisseur inconnu ou archivé');

      // Verrou par lot, dans un ordre stable (comme les autres mouvements de stock).
      const lotIds = [...new Set(input.lines.map((l) => l.lotId))].sort();
      for (const lotId of lotIds) {
        await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [lotId]);
      }
      const { rows: lots } = await client.query<{
        lot_id: string;
        product_id: string;
        lot_number: string;
        quantity: string;
      }>(
        `SELECT lot_id, product_id, lot_number, quantity FROM lot_balances
         WHERE lot_id = ANY($1::uuid[])`,
        [lotIds],
      );
      const byId = new Map(lots.map((l) => [l.lot_id, l]));
      const remaining = new Map<string, number>();
      for (const line of input.lines) {
        const lot = byId.get(line.lotId);
        if (!lot) throw new NotFoundError('Lot introuvable');
        const available = remaining.get(line.lotId) ?? Number(lot.quantity);
        if (line.quantity > available) {
          throw new ConflictError(
            `Stock insuffisant sur le lot ${lot.lot_number} : ${available} disponible(s)`,
          );
        }
        remaining.set(line.lotId, available - line.quantity);
      }

      const op = governanceOp(
        auth,
        'stock.supplier_return',
        {
          supplierId: input.supplierId,
          returnRef: input.returnRef,
          lines: input.lines.map((l) => ({
            lotId: l.lotId,
            productId: byId.get(l.lotId)!.product_id,
            quantity: -l.quantity,
          })),
        },
        reason,
      );
      await this.journal.appendWith(client, auth.tenantId, op);
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO supplier_returns (tenant_id, supplier_id, return_ref, reason, operation_id,
           created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [auth.tenantId, input.supplierId, input.returnRef, reason, op.id, auth.userId],
      );
      for (const line of input.lines) {
        await client.query(
          `INSERT INTO stock_movements (tenant_id, operation_id, lot_id, product_id, type,
             quantity, created_by)
           VALUES ($1, $2, $3, $4, 'supplier_return', $5, $6)`,
          [
            auth.tenantId,
            op.id,
            line.lotId,
            byId.get(line.lotId)!.product_id,
            -line.quantity,
            auth.userId,
          ],
        );
      }
      return rows[0]!.id;
    });
    const all = await this.list(auth, { supplierId: input.supplierId, limit: 500 });
    return all.find((r) => r.id === id)!;
  }
}
