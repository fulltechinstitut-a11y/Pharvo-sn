import { Injectable } from '@nestjs/common';
import {
  MOVEMENT_RULES,
  movementNeedsReview,
  movementValueXof,
  stockAdjustmentSettingsOf,
  type ApprovalMovementType,
  type MovementInput,
  type SensitiveDecisionInput,
  type SensitiveRequestStatus,
  type StockAdjustmentSettings,
} from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { now, PermissionsService } from '../access/permissions.service';
import { ConflictError, NotFoundError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';
import { StockService, type RecordedMovement } from './stock.service';

interface RequestLine {
  lotId: string;
  lotNumber: string;
  productId: string;
  productName: string;
  quantity: number;
  unitPriceXof: number;
}

interface AdjustmentPayload {
  movementType: ApprovalMovementType;
  /** Motif complet (la colonne reason de la demande est limitée à 60 caractères). */
  reason: string;
  lines: RequestLine[];
}

/** Mouvement mis en attente de validation : le stock n'a pas bougé. */
export interface PendingMovement {
  pending: true;
  requestId: string;
  amountXof: number;
}

export interface StockAdjustmentRequestView {
  id: string;
  status: SensitiveRequestStatus;
  movementType: ApprovalMovementType;
  amountXof: number;
  reason: string;
  lines: RequestLine[];
  requestedById: string;
  requestedByName: string;
  deviceName: string;
  requestedAt: string;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionComment: string | null;
}

const STATUS_SQL = `CASE WHEN d.decision = 'rejected' THEN 'rejected'
                         WHEN d.decision = 'approved' THEN 'approved'
                         ELSE 'pending' END`;

type Outcome<T> = { ok: true; value: T } | { ok: false; deny: Record<string, unknown> };

/**
 * Régularisation de stock et casse avec seconde validation (S9, ADR-0022). Sous le seuil de
 * valeur, la personne habilitée enregistre seule ; au-delà (ou sans « Stock — Valider » pour une
 * régularisation), une demande attend dans « Validations en attente » et le stock ne bouge qu'à
 * la validation d'une autre personne. Le titulaire n'y est pas soumis.
 */
@Injectable()
export class StockAdjustmentsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
    private readonly perms: PermissionsService,
    private readonly stock: StockService,
  ) {}

  // --- Réglages ------------------------------------------------------------------------------

  async settings(auth: AuthContext): Promise<StockAdjustmentSettings> {
    return this.db.withTenant(auth.tenantId, (client) => this.settingsWith(client));
  }

  private async settingsWith(client: PoolClient): Promise<StockAdjustmentSettings> {
    const { rows } = await client.query<{ stock_adjustment_settings: unknown }>(
      'SELECT stock_adjustment_settings FROM tenant_settings',
    );
    return stockAdjustmentSettingsOf(rows[0]?.stock_adjustment_settings);
  }

  async updateSettings(
    auth: AuthContext,
    input: StockAdjustmentSettings,
  ): Promise<StockAdjustmentSettings> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const before = await this.settingsWith(client);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'settings.stock_adjustments.update', { before, after: input }),
      );
      await client.query(
        `INSERT INTO tenant_settings (tenant_id, stock_adjustment_settings, updated_at, updated_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id) DO UPDATE
           SET stock_adjustment_settings = $2, updated_at = $3, updated_by = $4`,
        [auth.tenantId, JSON.stringify(input), now(), auth.userId],
      );
      return input;
    });
  }

  // --- Saisie ----------------------------------------------------------------------------------

  /** Mouvement saisi au back-office : direct, ou mis en attente de validation. */
  async record(
    auth: AuthContext,
    input: MovementInput,
  ): Promise<RecordedMovement | PendingMovement> {
    const type = input.type;
    if (!MOVEMENT_RULES[type].manual || !movementNeedsReview(type)) {
      return this.stock.record(auth, input);
    }
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { reason, lots } = await this.stock.checkWith(client, input);
      const productIds = [...new Set([...lots.values()].map((l) => l.product_id))];
      const { rows: products } = await client.query<{
        id: string;
        name: string;
        sale_price_xof: string;
      }>('SELECT id, name, sale_price_xof FROM products WHERE id = ANY($1::uuid[])', [productIds]);
      const byProduct = new Map(products.map((p) => [p.id, p]));
      const lines: RequestLine[] = input.lines.map((l) => {
        const lot = lots.get(l.lotId)!;
        const product = byProduct.get(lot.product_id)!;
        return {
          lotId: l.lotId,
          lotNumber: lot.lot_number,
          productId: product.id,
          productName: product.name,
          quantity: l.quantity,
          unitPriceXof: Number(product.sale_price_xof),
        };
      });
      const amountXof = movementValueXof(lines);
      const settings = await this.settingsWith(client);

      if (auth.isOwner || (await this.mayRecordAlone(auth, type, amountXof, settings))) {
        return this.stock.recordWith(client, auth, input);
      }

      const payload: AdjustmentPayload = { movementType: type, reason: reason ?? '', lines };
      const op = {
        ...governanceOp(auth, 'stock.adjustment.request', { ...payload }, reason),
        amountXof,
      };
      await this.journal.appendWith(client, auth.tenantId, op);
      await client.query(
        `INSERT INTO sensitive_requests (id, tenant_id, type, amount_xof, reason, payload,
           product_id, requested_by, device_id, created_at)
         VALUES ($1, $2, 'stock_adjustment', $3, $4, $5, $6, $7, $8, $9)`,
        [
          op.id,
          auth.tenantId,
          amountXof,
          (reason ?? '').slice(0, 60),
          JSON.stringify(payload),
          productIds.length === 1 ? productIds[0] : null,
          auth.userId,
          auth.deviceId,
          now(),
        ],
      );
      return { pending: true as const, requestId: op.id, amountXof };
    });
  }

  /**
   * Seul sous le seuil : « Stock — Valider » pour une régularisation, « Stock — Créer » pour la
   * casse. Le seuil propre au rôle l'emporte sur celui de l'officine.
   */
  private async mayRecordAlone(
    auth: AuthContext,
    type: ApprovalMovementType,
    amountXof: number,
    settings: StockAdjustmentSettings,
  ): Promise<boolean> {
    const decision = await this.perms.check(
      auth,
      'stock',
      type === 'adjustment' ? 'validate' : 'create',
      { amountXof, defaultSecondApprovalAboveXof: settings.aboveXof },
    );
    return decision.allowed && !decision.requiresSecondApproval;
  }

  // --- Validation ------------------------------------------------------------------------------

  /** Décision d'une autre personne habilitée ; à la validation, le mouvement s'enregistre. */
  async decide(
    auth: AuthContext,
    requestId: string,
    input: SensitiveDecisionInput,
  ): Promise<StockAdjustmentRequestView> {
    const outcome = await this.db.withTenant(
      auth.tenantId,
      async (client): Promise<Outcome<string>> => {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`request:${requestId}`]);
        const req = await this.loadWith(client, requestId);
        if (!req) throw new NotFoundError('Demande introuvable');
        if (req.status !== 'pending') throw new ConflictError('Cette demande a déjà été traitée');
        if (req.requestedById === auth.userId) {
          return { ok: false, deny: { reason: 'self_validation', requestId } };
        }
        const decision = await this.perms.check(auth, 'stock', 'validate', {
          amountXof: req.amountXof,
        });
        if (!decision.allowed) {
          return {
            ok: false,
            deny: { module: 'stock', action: 'validate', reason: decision.reason },
          };
        }
        const approve = input.decision === 'approve';
        const op = {
          ...governanceOp(
            auth,
            approve ? 'sensitive.approve' : 'sensitive.reject',
            { requestId, movementType: req.movementType },
            input.comment?.trim() || (approve ? 'Demande validée' : 'Demande refusée'),
          ),
          amountXof: req.amountXof,
          linkedOperationId: requestId,
        };
        await this.journal.appendWith(client, auth.tenantId, op);
        await client.query(
          `INSERT INTO sensitive_decisions (request_id, tenant_id, operation_id, decision,
             decided_by, comment, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            requestId,
            auth.tenantId,
            op.id,
            approve ? 'approved' : 'rejected',
            auth.userId,
            input.comment ?? null,
            now(),
          ],
        );
        if (approve) {
          // Les contrôles sont refaits sur le stock du moment (il a pu bouger depuis la demande).
          await this.stock.recordWith(
            client,
            auth,
            {
              type: req.movementType,
              reason: req.reason,
              lines: req.lines.map((l) => ({ lotId: l.lotId, quantity: l.quantity })),
            },
            { requestId, requestedBy: req.requestedById },
          );
        }
        return { ok: true, value: requestId };
      },
    );
    if (!outcome.ok) {
      return this.perms.deny(
        auth,
        outcome.deny,
        outcome.deny.reason === 'self_validation'
          ? 'Vous ne pouvez pas valider votre propre demande'
          : 'Vous n’avez pas la permission de valider cette demande',
      );
    }
    const [view] = await this.list(auth, { id: outcome.value });
    return view!;
  }

  private async loadWith(client: PoolClient, id: string) {
    const [view] = await this.listWith(client, { id });
    return view;
  }

  async list(
    auth: AuthContext,
    filter: { id?: string; status?: SensitiveRequestStatus; limit?: number },
  ): Promise<StockAdjustmentRequestView[]> {
    return this.db.withTenant(auth.tenantId, (client) => this.listWith(client, filter));
  }

  private async listWith(
    client: PoolClient,
    filter: { id?: string; status?: SensitiveRequestStatus; limit?: number },
  ): Promise<StockAdjustmentRequestView[]> {
    const where: string[] = [`r.type = 'stock_adjustment'`];
    const params: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replace('?', `$${params.length}`));
    };
    if (filter.id) add('r.id = ?', filter.id);
    if (filter.status) add(`(${STATUS_SQL}) = ?`, filter.status);
    params.push(Math.min(filter.limit ?? 100, 200));
    const { rows } = await client.query<{
      id: string;
      status: SensitiveRequestStatus;
      amount_xof: string;
      reason: string;
      payload: AdjustmentPayload;
      requested_by: string;
      requested_by_name: string;
      device_name: string;
      created_at: Date;
      decided_by_name: string | null;
      decided_at: Date | null;
      decision_comment: string | null;
    }>(
      `SELECT r.id, ${STATUS_SQL} AS status, r.amount_xof, r.reason, r.payload, r.requested_by,
              u.full_name AS requested_by_name, dv.name AS device_name, r.created_at,
              du.full_name AS decided_by_name, d.created_at AS decided_at,
              d.comment AS decision_comment
       FROM sensitive_requests r
       JOIN users u ON u.id = r.requested_by
       JOIN devices dv ON dv.id = r.device_id
       LEFT JOIN sensitive_decisions d ON d.request_id = r.id
       LEFT JOIN users du ON du.id = d.decided_by
       WHERE ${where.join(' AND ')}
       ORDER BY r.created_at DESC
       LIMIT $${params.length}`,
      params,
    );
    return rows.map((r) => ({
      id: r.id,
      status: r.status,
      movementType: r.payload.movementType,
      amountXof: Number(r.amount_xof),
      reason: r.payload.reason || r.reason,
      lines: r.payload.lines,
      requestedById: r.requested_by,
      requestedByName: r.requested_by_name,
      deviceName: r.device_name,
      requestedAt: r.created_at.toISOString(),
      decidedByName: r.decided_by_name,
      decidedAt: r.decided_at?.toISOString() ?? null,
      decisionComment: r.decision_comment,
    }));
  }
}
