import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  dakarToday,
  lineGaps,
  lineProblems,
  receptionTotals,
  type LineGaps,
  type ReceptionInput,
  type ReceptionStatus,
  type ReceptionTotals,
} from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';

export interface ReceptionLineView {
  id: string;
  lineNo: number;
  productId: string;
  productName: string;
  productPresentation: string | null;
  expectedQty: number;
  receivedQty: number;
  damagedQty: number;
  lotNumber: string | null;
  expiresOn: string | null;
  purchasePriceXof: number | null;
  lotId: string | null;
  gaps: LineGaps;
  /** Ce qui empêche encore la validation (vide pour une ligne prête). */
  problems: string[];
}

export interface ReceptionSummary {
  id: string;
  supplierId: string;
  supplierName: string;
  deliveryRef: string;
  documentDate: string;
  notes: string | null;
  status: ReceptionStatus;
  version: number;
  createdAt: string;
  createdByName: string;
  updatedAt: string;
  validatedAt: string | null;
  validatedByName: string | null;
  validationOperationId: string | null;
  acceptedValueXof: number | null;
  cancelledAt: string | null;
  cancelledByName: string | null;
  cancelReason: string | null;
  totals: ReceptionTotals;
}

export interface ReceptionDetail extends ReceptionSummary {
  /** Nom de l'officine, pour le bordereau et la facture imprimés. */
  pharmacyName: string;
  lines: ReceptionLineView[];
  /** Vrai si le brouillon peut être validé tel quel. */
  ready: boolean;
}

export interface ReceptionFilter {
  status?: ReceptionStatus | undefined;
  supplierId?: string | undefined;
  limit?: number | undefined;
}

interface HeaderRow {
  id: string;
  supplier_id: string;
  supplier_name: string;
  delivery_ref: string;
  document_date: string;
  notes: string | null;
  status: ReceptionStatus;
  version: number;
  created_at: Date;
  created_by_name: string;
  updated_at: Date;
  validated_at: Date | null;
  validated_by_name: string | null;
  validation_operation_id: string | null;
  accepted_value_xof: string | null;
  cancelled_at: Date | null;
  cancelled_by_name: string | null;
  cancel_reason: string | null;
}

interface LineRow {
  id: string;
  reception_id: string;
  line_no: number;
  product_id: string;
  product_name: string;
  product_presentation: string | null;
  product_status: 'active' | 'archived';
  expected_qty: number;
  received_qty: number;
  damaged_qty: number;
  lot_number: string | null;
  expires_on: string | null;
  purchase_price_xof: string | null;
  lot_id: string | null;
}

const HEADER_SELECT = `
  SELECT r.id, r.supplier_id, s.name AS supplier_name, r.delivery_ref, r.document_date, r.notes,
         r.status, r.version, r.created_at, cu.full_name AS created_by_name, r.updated_at,
         r.validated_at, vu.full_name AS validated_by_name, r.validation_operation_id,
         r.accepted_value_xof, r.cancelled_at, xu.full_name AS cancelled_by_name, r.cancel_reason
  FROM receptions r
  JOIN suppliers s ON s.id = r.supplier_id
  JOIN users cu ON cu.id = r.created_by
  LEFT JOIN users vu ON vu.id = r.validated_by
  LEFT JOIN users xu ON xu.id = r.cancelled_by`;

const LINE_SELECT = `
  SELECT l.id, l.reception_id, l.line_no, l.product_id, p.name AS product_name,
         p.presentation AS product_presentation, p.status AS product_status, l.expected_qty,
         l.received_qty, l.damaged_qty, l.lot_number, l.expires_on, l.purchase_price_xof, l.lot_id
  FROM reception_lines l
  JOIN products p ON p.id = l.product_id`;

const PG_UNIQUE = '23505';

function toLine(r: LineRow, status: ReceptionStatus, today: string): ReceptionLineView {
  const line = {
    expectedQty: r.expected_qty,
    receivedQty: r.received_qty,
    damagedQty: r.damaged_qty,
    lotNumber: r.lot_number,
    expiresOn: r.expires_on,
  };
  const problems = status === 'draft' ? lineProblems(line, today) : [];
  if (status === 'draft' && r.product_status !== 'active') problems.push('Produit archivé');
  return {
    id: r.id,
    lineNo: r.line_no,
    productId: r.product_id,
    productName: r.product_name,
    productPresentation: r.product_presentation,
    ...line,
    purchasePriceXof: r.purchase_price_xof === null ? null : Number(r.purchase_price_xof),
    lotId: r.lot_id,
    gaps: lineGaps(line),
    problems,
  };
}

function toSummary(h: HeaderRow, lines: ReceptionLineView[]): ReceptionSummary {
  return {
    id: h.id,
    supplierId: h.supplier_id,
    supplierName: h.supplier_name,
    deliveryRef: h.delivery_ref,
    documentDate: h.document_date,
    notes: h.notes,
    status: h.status,
    version: h.version,
    createdAt: h.created_at.toISOString(),
    createdByName: h.created_by_name,
    updatedAt: h.updated_at.toISOString(),
    validatedAt: h.validated_at?.toISOString() ?? null,
    validatedByName: h.validated_by_name,
    validationOperationId: h.validation_operation_id,
    acceptedValueXof: h.accepted_value_xof === null ? null : Number(h.accepted_value_xof),
    cancelledAt: h.cancelled_at?.toISOString() ?? null,
    cancelledByName: h.cancelled_by_name,
    cancelReason: h.cancel_reason,
    totals: receptionTotals(lines),
  };
}

const duplicateDelivery = (err: { code?: string }): never => {
  if (err.code === PG_UNIQUE) {
    throw new ConflictError('Ce bon de livraison est déjà saisi pour ce fournisseur');
  }
  throw err;
};

/**
 * Réceptions fournisseurs (F-02) : document → quantités attendues / reçues / abîmées → lots et
 * péremptions → écarts → validation. Le brouillon se modifie librement et ne touche pas au
 * stock ; la validation, réservée aux personnes habilitées, crée les lots manquants et les
 * mouvements « réception » dans une seule transaction, puis fige la réception.
 */
@Injectable()
export class ReceptionsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
  ) {}

  async list(auth: AuthContext, filter: ReceptionFilter = {}): Promise<ReceptionSummary[]> {
    const params: unknown[] = [];
    const where: string[] = [];
    if (filter.status) {
      params.push(filter.status);
      where.push(`r.status = $${params.length}`);
    }
    if (filter.supplierId) {
      params.push(filter.supplierId);
      where.push(`r.supplier_id = $${params.length}`);
    }
    params.push(Math.min(filter.limit ?? 100, 500));
    const today = dakarToday();
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<HeaderRow>(
        `${HEADER_SELECT}
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY (r.status = 'draft') DESC, r.created_at DESC, r.id
         LIMIT $${params.length}`,
        params,
      );
      if (!rows.length) return [];
      const lines = await client.query<LineRow>(
        `${LINE_SELECT} WHERE l.reception_id = ANY($1::uuid[]) ORDER BY l.line_no`,
        [rows.map((r) => r.id)],
      );
      return rows.map((h) =>
        toSummary(
          h,
          lines.rows.filter((l) => l.reception_id === h.id).map((l) => toLine(l, h.status, today)),
        ),
      );
    });
  }

  async get(auth: AuthContext, id: string): Promise<ReceptionDetail> {
    return this.db.withTenant(auth.tenantId, (client) => this.getWith(client, id));
  }

  async create(auth: AuthContext, input: ReceptionInput): Promise<ReceptionDetail> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      await this.assertSupplier(client, input.supplierId);
      await this.assertProducts(client, input);
      const id = randomUUID();
      await client
        .query(
          `INSERT INTO receptions (id, tenant_id, supplier_id, delivery_ref, document_date, notes,
             created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $7)`,
          [
            id,
            auth.tenantId,
            input.supplierId,
            input.deliveryRef,
            input.documentDate,
            input.notes,
            auth.userId,
          ],
        )
        .catch(duplicateDelivery);
      await this.insertLines(client, auth, id, input);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'reception.created', {
          receptionId: id,
          supplierId: input.supplierId,
          deliveryRef: input.deliveryRef,
          documentDate: input.documentDate,
          lineCount: input.lines.length,
        }),
      );
      return this.getWith(client, id);
    });
  }

  /** Remplace l'en-tête et les lignes d'un brouillon (contrôle de version optimiste). */
  async update(
    auth: AuthContext,
    id: string,
    input: ReceptionInput,
    expectedVersion: number,
  ): Promise<ReceptionDetail> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      await this.lockDraft(client, id, expectedVersion);
      await this.assertSupplier(client, input.supplierId);
      await this.assertProducts(client, input);
      await client
        .query(
          `UPDATE receptions SET supplier_id = $2, delivery_ref = $3, document_date = $4,
             notes = $5, version = version + 1, updated_at = now(), updated_by = $6
           WHERE id = $1`,
          [id, input.supplierId, input.deliveryRef, input.documentDate, input.notes, auth.userId],
        )
        .catch(duplicateDelivery);
      await client.query(`DELETE FROM reception_lines WHERE reception_id = $1`, [id]);
      await this.insertLines(client, auth, id, input);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'reception.updated', {
          receptionId: id,
          version: expectedVersion + 1,
          supplierId: input.supplierId,
          deliveryRef: input.deliveryRef,
          documentDate: input.documentDate,
          lineCount: input.lines.length,
        }),
      );
      return this.getWith(client, id);
    });
  }

  /**
   * Valide un brouillon : crée les lots manquants, enregistre les mouvements « réception »
   * (quantités reçues moins abîmées), fige la réception. Tout ou rien.
   */
  async validate(auth: AuthContext, id: string, expectedVersion: number): Promise<ReceptionDetail> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      await this.lockDraft(client, id, expectedVersion);
      const draft = await this.getWith(client, id);
      if (!draft.lines.length) throw new ValidationError('La réception ne contient aucune ligne');
      const blocking = draft.lines.filter((l) => l.problems.length > 0);
      if (blocking.length) {
        throw new ValidationError(
          blocking
            .map((l) => `Ligne ${l.lineNo} (${l.productName}) : ${l.problems.join(', ')}`)
            .join(' ; '),
        );
      }
      const supplier = await client.query<{ name: string }>(
        `SELECT name FROM suppliers WHERE id = $1 AND status = 'active'`,
        [draft.supplierId],
      );
      if (!supplier.rows[0]) throw new ValidationError('Fournisseur archivé : réception bloquée');

      const totals = receptionTotals(draft.lines);
      const op = governanceOp(auth, 'reception.validated', {
        receptionId: id,
        supplierId: draft.supplierId,
        deliveryRef: draft.deliveryRef,
        documentDate: draft.documentDate,
        totals,
        lines: [] as Record<string, unknown>[],
      });
      op.amountXof = totals.acceptedValueXof;
      const journalLines = op.payload.lines as Record<string, unknown>[];

      // Les lots sont créés et rattachés avant l'écriture au journal, qui doit tous les citer.
      const lotIds = new Map<string, string>();
      const created: string[] = [];
      for (const line of draft.lines) {
        let lotId: string | null = null;
        if (line.gaps.accepted > 0) {
          const key = `${line.productId}|${line.lotNumber}|${line.expiresOn}`;
          lotId = lotIds.get(key) ?? null;
          if (!lotId) {
            await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [key]);
            const existing = await client.query<{ id: string }>(
              `SELECT id FROM lots WHERE product_id = $1 AND lot_number = $2 AND expires_on = $3`,
              [line.productId, line.lotNumber, line.expiresOn],
            );
            lotId = existing.rows[0]?.id ?? randomUUID();
            if (!existing.rows[0]) created.push(lotId);
            lotIds.set(key, lotId);
          }
        }
        journalLines.push({
          lineNo: line.lineNo,
          productId: line.productId,
          lotId,
          lotNumber: line.lotNumber,
          expiresOn: line.expiresOn,
          expectedQty: line.expectedQty,
          receivedQty: line.receivedQty,
          damagedQty: line.damagedQty,
          accepted: line.gaps.accepted,
          purchasePriceXof: line.purchasePriceXof,
        });
      }
      op.payload.createdLotIds = created;
      await this.journal.appendWith(client, auth.tenantId, op);

      const inserted = new Set<string>();
      for (const line of draft.lines) {
        const entry = journalLines.find((j) => j.lineNo === line.lineNo)!;
        const lotId = entry.lotId as string | null;
        if (!lotId) continue;
        if (created.includes(lotId) && !inserted.has(lotId)) {
          await client
            .query(
              `INSERT INTO lots (id, tenant_id, product_id, lot_number, expires_on,
                 purchase_price_xof, supplier_name, supplier_id, reception_ref, created_by,
                 operation_id)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
              [
                lotId,
                auth.tenantId,
                line.productId,
                line.lotNumber,
                line.expiresOn,
                line.purchasePriceXof,
                supplier.rows[0].name,
                draft.supplierId,
                draft.deliveryRef,
                auth.userId,
                op.id,
              ],
            )
            .catch((err: { code?: string }) => {
              if (err.code === PG_UNIQUE) {
                throw new ConflictError('Lot créé en parallèle par un autre poste : réessayer');
              }
              throw err;
            });
          inserted.add(lotId);
        }
        await client.query(
          `INSERT INTO stock_movements (tenant_id, operation_id, lot_id, product_id, type,
             quantity, created_by)
           VALUES ($1, $2, $3, $4, 'reception', $5, $6)`,
          [auth.tenantId, op.id, lotId, line.productId, line.gaps.accepted, auth.userId],
        );
        await client.query(`UPDATE reception_lines SET lot_id = $2 WHERE id = $1`, [
          line.id,
          lotId,
        ]);
      }
      await client.query(
        `UPDATE receptions SET status = 'validated', version = version + 1, updated_at = now(),
           updated_by = $2, validated_at = now(), validated_by = $2,
           validation_operation_id = $3, accepted_value_xof = $4
         WHERE id = $1`,
        [id, auth.userId, op.id, totals.acceptedValueXof],
      );
      return this.getWith(client, id);
    });
  }

  /** Annule un brouillon, avec motif. Le bon reste visible ; son numéro redevient libre. */
  async cancel(
    auth: AuthContext,
    id: string,
    expectedVersion: number,
    reason: string,
  ): Promise<ReceptionDetail> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      await this.lockDraft(client, id, expectedVersion);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'reception.cancelled', { receptionId: id }, reason),
      );
      await client.query(
        `UPDATE receptions SET status = 'cancelled', version = version + 1, updated_at = now(),
           updated_by = $2, cancelled_at = now(), cancelled_by = $2, cancel_reason = $3
         WHERE id = $1`,
        [id, auth.userId, reason],
      );
      return this.getWith(client, id);
    });
  }

  // --- Interne -----------------------------------------------------------------------------

  private async getWith(client: PoolClient, id: string): Promise<ReceptionDetail> {
    const { rows } = await client.query<HeaderRow>(`${HEADER_SELECT} WHERE r.id = $1`, [id]);
    const h = rows[0];
    if (!h) throw new NotFoundError('Réception introuvable');
    const today = dakarToday();
    const lines = (
      await client.query<LineRow>(`${LINE_SELECT} WHERE l.reception_id = $1 ORDER BY l.line_no`, [
        id,
      ])
    ).rows.map((l) => toLine(l, h.status, today));
    const tenant = await client.query<{ name: string }>(
      'SELECT t.name FROM receptions r JOIN tenants t ON t.id = r.tenant_id WHERE r.id = $1',
      [id],
    );
    return {
      ...toSummary(h, lines),
      pharmacyName: tenant.rows[0]!.name,
      lines,
      ready: h.status === 'draft' && lines.length > 0 && lines.every((l) => !l.problems.length),
    };
  }

  private async lockDraft(client: PoolClient, id: string, expectedVersion: number): Promise<void> {
    const { rows } = await client.query<{ status: ReceptionStatus; version: number }>(
      `SELECT status, version FROM receptions WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const r = rows[0];
    if (!r) throw new NotFoundError('Réception introuvable');
    if (r.status !== 'draft') {
      throw new ConflictError(
        r.status === 'validated' ? 'Réception déjà validée' : 'Réception annulée',
      );
    }
    if (r.version !== expectedVersion) {
      throw new ConflictError(
        'Cette réception a été modifiée entre-temps sur un autre poste : recharger la page',
      );
    }
  }

  private async assertSupplier(client: PoolClient, supplierId: string): Promise<void> {
    const { rowCount } = await client.query(
      `SELECT 1 FROM suppliers WHERE id = $1 AND status = 'active'`,
      [supplierId],
    );
    if (!rowCount) throw new ValidationError('Fournisseur inconnu ou archivé');
  }

  private async assertProducts(client: PoolClient, input: ReceptionInput): Promise<void> {
    const ids = [...new Set(input.lines.map((l) => l.productId))];
    if (!ids.length) return;
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM products WHERE id = ANY($1::uuid[]) AND status = 'active'`,
      [ids],
    );
    if (rows.length !== ids.length) throw new ValidationError('Produit inconnu ou archivé');
  }

  private async insertLines(
    client: PoolClient,
    auth: AuthContext,
    receptionId: string,
    input: ReceptionInput,
  ): Promise<void> {
    let lineNo = 0;
    for (const l of input.lines) {
      lineNo += 1;
      if (l.damagedQty > l.receivedQty) {
        throw new ValidationError(`Ligne ${lineNo} : la quantité abîmée dépasse la quantité reçue`);
      }
      if (l.expectedQty === 0 && l.receivedQty === 0) {
        throw new ValidationError(`Ligne ${lineNo} : ni attendu ni reçu`);
      }
      await client.query(
        `INSERT INTO reception_lines (tenant_id, reception_id, line_no, product_id, expected_qty,
           received_qty, damaged_qty, lot_number, expires_on, purchase_price_xof)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          auth.tenantId,
          receptionId,
          lineNo,
          l.productId,
          l.expectedQty,
          l.receivedQty,
          l.damagedQty,
          l.lotNumber,
          l.expiresOn,
          l.purchasePriceXof,
        ],
      );
    }
  }
}
