import { Injectable } from '@nestjs/common';
import {
  allocateRefund,
  discountedRefund,
  planReversal,
  REFUND_ORDER,
  reversalSettingsOf,
  type PaymentMethod,
  type ReversalKind,
  type ReversalLinePlan,
  type ReversalRequestInput,
  type ReversalSettings,
  type SensitiveDecisionInput,
  type SensitiveRequestStatus,
} from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { now, PermissionsService } from '../access/permissions.service';
import { requireOpenCashSession } from '../cash/open-session';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';

export interface ReversalRequestView {
  id: string;
  status: SensitiveRequestStatus;
  kind: ReversalKind;
  saleId: string;
  saleNo: number;
  saleAt: string;
  amountXof: number;
  reason: string;
  comment: string | null;
  lines: ReversalLinePlan[];
  refunds: Partial<Record<PaymentMethod, number>>;
  requestedById: string;
  requestedByName: string;
  deviceName: string;
  requestedAt: string;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionComment: string | null;
  /** La contre-opération, une fois appliquée. */
  reversalId: string | null;
}

interface RequestPayload {
  kind: ReversalKind;
  lines: ReversalLinePlan[];
  refunds: Partial<Record<PaymentMethod, number>>;
}

type Outcome<T> = { ok: true; value: T } | { ok: false; deny: Record<string, unknown> };

const DAY_MS = 24 * 60 * 60 * 1000;

const STATUS_SQL = `CASE WHEN d.decision = 'rejected' THEN 'rejected'
                         WHEN rv.id IS NOT NULL THEN 'approved'
                         ELSE 'pending' END`;

/**
 * Annulations et retours de vente (PRD Epic E, ADR-0018) : la demande est motivée ; sous le
 * seuil, une personne habilitée l'applique seule ; au-delà, une autre personne habilitée doit la
 * valider. La contre-opération rend le stock, sort les espèces de la caisse ou diminue la dette.
 */
@Injectable()
export class ReversalsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
    private readonly perms: PermissionsService,
  ) {}

  // --- Réglages ------------------------------------------------------------------------------

  async settings(auth: AuthContext): Promise<ReversalSettings> {
    return this.db.withTenant(auth.tenantId, (client) => this.settingsWith(client));
  }

  async settingsWith(client: PoolClient): Promise<ReversalSettings> {
    const { rows } = await client.query<{ reversal_settings: unknown }>(
      'SELECT reversal_settings FROM tenant_settings',
    );
    return reversalSettingsOf(rows[0]?.reversal_settings);
  }

  async updateSettings(auth: AuthContext, input: ReversalSettings): Promise<ReversalSettings> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const before = await this.settingsWith(client);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'settings.reversal.update', { before, after: input }),
      );
      await client.query(
        `INSERT INTO tenant_settings (tenant_id, reversal_settings, updated_at, updated_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id) DO UPDATE
           SET reversal_settings = $2, updated_at = $3, updated_by = $4`,
        [auth.tenantId, JSON.stringify(input), now(), auth.userId],
      );
      return input;
    });
  }

  // --- Ce qui reste rendable sur un ticket ---------------------------------------------------

  /** Lignes du ticket, ce qui est déjà rendu ou en attente, et les demandes du ticket. */
  async forSale(auth: AuthContext, saleId: string) {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const sale = await this.loadSale(client, saleId);
      const settings = await this.settingsWith(client);
      const reserved = await this.reserved(client, saleId);
      const deadline = new Date(sale.createdAt.getTime() + settings.windowDays * DAY_MS);
      return {
        saleId,
        saleNo: sale.saleNo,
        deadline: deadline.toISOString(),
        expired: now() > deadline,
        reasons: settings.reasons,
        // Ticket remisé : le poste calcule le montant rendu au prorata (ADR-0019).
        grossXof: sale.grossXof,
        netXof: sale.netXof,
        refundableXof: Object.entries(sale.paid).reduce(
          (s, [m, v]) => s + (v ?? 0) - (reserved.refunds[m as PaymentMethod] ?? 0),
          0,
        ),
        lines: sale.lines.map((l) => ({
          lineNo: l.lineNo,
          productName: l.productName,
          quantity: l.quantity,
          unitPriceXof: l.unitPriceXof,
          reversedQuantity: reserved.quantities.get(l.lineNo) ?? 0,
        })),
        requests: await this.list(auth, { saleId }, client),
      };
    });
  }

  // --- Demande -------------------------------------------------------------------------------

  async request(
    auth: AuthContext,
    saleId: string,
    input: ReversalRequestInput,
  ): Promise<ReversalRequestView> {
    const outcome = await this.db.withTenant(
      auth.tenantId,
      async (client): Promise<Outcome<string>> => {
        const already = await client.query<{ requested_by: string; sale_id: string }>(
          'SELECT requested_by, sale_id FROM sensitive_requests WHERE id = $1',
          [input.clientRequestId],
        );
        if (already.rowCount) {
          const r = already.rows[0]!;
          if (r.requested_by !== auth.userId || r.sale_id !== saleId) {
            throw new ConflictError('Identifiant de demande déjà utilisé');
          }
          return { ok: true, value: input.clientRequestId };
        }
        const cashSessionId = await requireOpenCashSession(
          client,
          auth,
          'Ouvrez votre caisse avant d’annuler ou de rembourser un ticket',
        );
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`reversal:${saleId}`]);
        const sale = await this.loadSale(client, saleId);
        const settings = await this.settingsWith(client);
        if (!settings.reasons.includes(input.reason)) {
          throw new ValidationError('Motif inconnu : choisissez-le dans la liste');
        }
        if (now().getTime() > sale.createdAt.getTime() + settings.windowDays * DAY_MS) {
          throw new ValidationError(
            `Ce ticket a plus de ${settings.windowDays} jour(s) : il ne peut plus être annulé ni remboursé`,
          );
        }
        const reserved = await this.reserved(client, saleId);
        let plan: { lines: ReversalLinePlan[]; totalXof: number };
        let refunds: Partial<Record<PaymentMethod, number>>;
        try {
          plan = planReversal(
            input.kind,
            sale.lines.map((l) => ({
              ...l,
              reversedQuantity: reserved.quantities.get(l.lineNo) ?? 0,
            })),
            input.lines,
          );
          const refundable: Partial<Record<PaymentMethod, number>> = {};
          for (const m of REFUND_ORDER) {
            refundable[m] = (sale.paid[m] ?? 0) - (reserved.refunds[m] ?? 0);
          }
          // Ticket remisé (ADR-0019) : on rend au prorata du net payé ; le retour qui solde le
          // ticket rend tout ce qui reste.
          const completes = sale.lines.every(
            (l) =>
              (reserved.quantities.get(l.lineNo) ?? 0) +
                (plan.lines.find((x) => x.lineNo === l.lineNo)?.quantity ?? 0) ===
              l.quantity,
          );
          const remaining = Object.values(refundable).reduce((a, b) => a + (b ?? 0), 0);
          plan = {
            ...plan,
            totalXof: discountedRefund(
              plan.totalXof,
              { grossXof: sale.grossXof, netXof: sale.netXof },
              remaining,
              completes,
            ),
          };
          if (plan.totalXof <= 0) throw new Error('Rien à rembourser sur ce ticket');
          refunds = allocateRefund(plan.totalXof, refundable);
        } catch (e) {
          throw new ValidationError((e as Error).message);
        }

        const decision = await this.perms.check(auth, 'cancellation', 'cancel', {
          amountXof: plan.totalXof,
          defaultSecondApprovalAboveXof: settings.secondApprovalAboveXof,
        });
        if (!decision.allowed) {
          return {
            ok: false,
            deny: {
              module: 'cancellation',
              action: 'cancel',
              reason: decision.reason,
              amountXof: plan.totalXof,
            },
          };
        }
        const payload: RequestPayload = { kind: input.kind, lines: plan.lines, refunds };
        const op = {
          ...governanceOp(
            auth,
            'sale.reversal.request',
            { saleId, saleNo: sale.saleNo, comment: input.comment ?? null, ...payload },
            input.reason,
          ),
          id: input.clientRequestId,
          cashSessionId,
          amountXof: plan.totalXof,
          linkedOperationId: saleId,
        };
        await this.journal.appendWith(client, auth.tenantId, op);
        await client.query(
          `INSERT INTO sensitive_requests (id, tenant_id, type, amount_xof, reason, comment, payload,
             sale_id, cash_session_id, requested_by, device_id, created_at)
           VALUES ($1, $2, 'sale_reversal', $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            op.id,
            auth.tenantId,
            plan.totalXof,
            input.reason,
            input.comment ?? null,
            JSON.stringify(payload),
            saleId,
            cashSessionId,
            auth.userId,
            auth.deviceId,
            now(),
          ],
        );
        if (!decision.requiresSecondApproval) {
          await this.apply(client, auth, op.id, null);
        }
        return { ok: true, value: op.id };
      },
    );
    if (!outcome.ok) {
      return this.perms.deny(
        auth,
        outcome.deny,
        'Montant au-delà de ce que vous pouvez annuler ou rembourser',
      );
    }
    return this.get(auth, outcome.value);
  }

  // --- Décision d'une autre personne ---------------------------------------------------------

  async decide(
    auth: AuthContext,
    requestId: string,
    input: SensitiveDecisionInput,
  ): Promise<ReversalRequestView> {
    const outcome = await this.db.withTenant(
      auth.tenantId,
      async (client): Promise<Outcome<string>> => {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`request:${requestId}`]);
        const [req] = await this.list(auth, { id: requestId }, client);
        if (!req) throw new NotFoundError('Demande introuvable');
        if (req.status !== 'pending') throw new ConflictError('Cette demande a déjà été traitée');
        if (req.requestedById === auth.userId) {
          return { ok: false, deny: { reason: 'self_validation', requestId } };
        }
        const decision = await this.perms.check(auth, 'cancellation', 'validate', {
          amountXof: req.amountXof,
        });
        if (!decision.allowed) {
          return {
            ok: false,
            deny: { module: 'cancellation', action: 'validate', reason: decision.reason },
          };
        }
        const op = {
          ...governanceOp(
            auth,
            input.decision === 'approve' ? 'sensitive.approve' : 'sensitive.reject',
            { requestId, saleId: req.saleId, saleNo: req.saleNo },
            // Le journal exige un motif pour toute opération liée : la validation peut être muette.
            input.comment?.trim() ||
              (input.decision === 'approve' ? 'Demande validée' : 'Demande refusée'),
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
            input.decision === 'approve' ? 'approved' : 'rejected',
            auth.userId,
            input.comment ?? null,
            now(),
          ],
        );
        if (input.decision === 'approve') {
          await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
            `reversal:${req.saleId}`,
          ]);
          await this.apply(client, auth, requestId, auth.userId);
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
    return this.get(auth, outcome.value);
  }

  /** Contre-opération : stock rendu, espèces sorties, dette diminuée. */
  private async apply(
    client: PoolClient,
    auth: AuthContext,
    requestId: string,
    validatedBy: string | null,
  ): Promise<void> {
    const { rows } = await client.query<{
      sale_id: string;
      amount_xof: string;
      payload: RequestPayload;
      cash_session_id: string;
      requested_by: string;
      reason: string;
      session_status: string;
      customer_id: string | null;
    }>(
      `SELECT r.sale_id, r.amount_xof, r.payload, r.cash_session_id, r.requested_by, r.reason,
              cs.status AS session_status, s.customer_id
       FROM sensitive_requests r
       JOIN cash_sessions cs ON cs.id = r.cash_session_id
       JOIN sales s ON s.id = r.sale_id
       WHERE r.id = $1`,
      [requestId],
    );
    const r = rows[0]!;
    const cash = r.payload.refunds.cash ?? 0;
    if (cash > 0 && r.session_status !== 'open') {
      throw new ConflictError(
        'La caisse du demandeur est fermée : les espèces ne peuvent plus en sortir. Refusez la demande et faites-la refaire.',
      );
    }
    const total = Number(r.amount_xof);
    const op = {
      ...governanceOp(
        auth,
        'sale.reversal',
        {
          requestId,
          saleId: r.sale_id,
          requestedBy: r.requested_by,
          validatedBy,
          ...r.payload,
        },
        r.reason,
      ),
      cashSessionId: cash > 0 ? r.cash_session_id : null,
      amountXof: total,
      linkedOperationId: r.sale_id,
    };
    await this.journal.appendWith(client, auth.tenantId, op);
    const at = now();
    await client.query(
      `INSERT INTO sale_reversals (id, tenant_id, request_id, sale_id, kind, total_xof,
         cash_session_id, created_by, validated_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        op.id,
        auth.tenantId,
        requestId,
        r.sale_id,
        r.payload.kind,
        total,
        cash > 0 ? r.cash_session_id : null,
        r.requested_by,
        validatedBy,
        at,
      ],
    );
    const { rows: saleLines } = await client.query<{ line_no: number; product_id: string }>(
      'SELECT line_no, product_id FROM sale_lines WHERE sale_id = $1',
      [r.sale_id],
    );
    for (const line of r.payload.lines) {
      const productId = saleLines.find((l) => l.line_no === line.lineNo)!.product_id;
      await client.query(
        `INSERT INTO sale_reversal_lines (tenant_id, reversal_id, line_no, product_id, quantity,
           amount_xof)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [auth.tenantId, op.id, line.lineNo, productId, line.quantity, line.amountXof],
      );
      await this.returnToLots(client, auth, op.id, r.sale_id, productId, line.quantity, r);
    }
    for (const [method, amount] of Object.entries(r.payload.refunds)) {
      if (!amount) continue;
      await client.query(
        `INSERT INTO sale_reversal_refunds (tenant_id, reversal_id, method, amount_xof)
         VALUES ($1, $2, $3, $4)`,
        [auth.tenantId, op.id, method, amount],
      );
    }
    const credit = r.payload.refunds.credit ?? 0;
    if (credit > 0 && r.customer_id) {
      await client.query(
        `INSERT INTO customer_credit_entries (id, tenant_id, customer_id, kind, amount_xof, sale_id,
           cash_session_id, created_by, created_at)
         VALUES ($1, $2, $3, 'reversal', $4, $5, $6, $7, $8)`,
        [
          op.id,
          auth.tenantId,
          r.customer_id,
          credit,
          r.sale_id,
          r.cash_session_id,
          r.requested_by,
          at,
        ],
      );
    }
  }

  /** Le produit rendu retourne dans les lots d'où il était sorti, le dernier sorti d'abord. */
  private async returnToLots(
    client: PoolClient,
    auth: AuthContext,
    reversalId: string,
    saleId: string,
    productId: string,
    quantity: number,
    req: { requested_by: string },
  ): Promise<void> {
    const { rows } = await client.query<{ lot_id: string; remaining: string }>(
      `SELECT m.lot_id,
              -sum(m.quantity) - coalesce((
                SELECT sum(rm.quantity) FROM stock_movements rm
                JOIN sale_reversals sr ON sr.id = rm.operation_id
                WHERE sr.sale_id = $1 AND rm.type = 'customer_return'
                  AND rm.lot_id = m.lot_id AND rm.operation_id <> $3), 0) AS remaining
       FROM stock_movements m JOIN lots l ON l.id = m.lot_id
       WHERE m.operation_id = $1 AND m.type = 'sale' AND m.product_id = $2
       GROUP BY m.lot_id, l.expires_on
       ORDER BY l.expires_on DESC`,
      [saleId, productId, reversalId],
    );
    let left = quantity;
    for (const lot of rows) {
      const take = Math.min(left, Number(lot.remaining));
      if (take <= 0) continue;
      await client.query(
        `INSERT INTO stock_movements (tenant_id, operation_id, lot_id, product_id, type, quantity,
           created_by)
         VALUES ($1, $2, $3, $4, 'customer_return', $5, $6)`,
        [auth.tenantId, reversalId, lot.lot_id, productId, take, req.requested_by],
      );
      left -= take;
      if (left === 0) break;
    }
    if (left > 0)
      throw new ConflictError('Les lots de ce produit ne correspondent plus à la vente');
  }

  // --- Lecture -------------------------------------------------------------------------------

  async get(auth: AuthContext, id: string): Promise<ReversalRequestView> {
    const [r] = await this.db.withTenant(auth.tenantId, (client) =>
      this.list(auth, { id }, client),
    );
    if (!r) throw new NotFoundError('Demande introuvable');
    return r;
  }

  async list(
    auth: AuthContext,
    filter: {
      id?: string;
      saleId?: string;
      status?: SensitiveRequestStatus;
      requestedBy?: string;
      limit?: number;
    },
    client?: PoolClient,
  ): Promise<ReversalRequestView[]> {
    const run = async (c: PoolClient) => {
      const where: string[] = [];
      const params: unknown[] = [];
      const add = (sql: string, v: unknown) => {
        params.push(v);
        where.push(sql.replace('?', `$${params.length}`));
      };
      if (filter.id) add('r.id = ?', filter.id);
      if (filter.saleId) add('r.sale_id = ?', filter.saleId);
      if (filter.requestedBy) add('r.requested_by = ?', filter.requestedBy);
      if (filter.status) add(`(${STATUS_SQL}) = ?`, filter.status);
      params.push(Math.min(filter.limit ?? 100, 200));
      const { rows } = await c.query<{
        id: string;
        status: SensitiveRequestStatus;
        sale_id: string;
        sale_no: string;
        sale_at: Date;
        amount_xof: string;
        reason: string;
        comment: string | null;
        payload: RequestPayload;
        requested_by: string;
        requested_by_name: string;
        device_name: string;
        created_at: Date;
        decided_by_name: string | null;
        decided_at: Date | null;
        decision_comment: string | null;
        reversal_id: string | null;
      }>(
        `SELECT r.id, ${STATUS_SQL} AS status, r.sale_id, s.sale_no, s.created_at AS sale_at,
                r.amount_xof, r.reason, r.comment, r.payload, r.requested_by,
                u.full_name AS requested_by_name, dv.name AS device_name, r.created_at,
                du.full_name AS decided_by_name, d.created_at AS decided_at,
                d.comment AS decision_comment, rv.id AS reversal_id
         FROM sensitive_requests r
         JOIN sales s ON s.id = r.sale_id AND r.type = 'sale_reversal'
         JOIN users u ON u.id = r.requested_by
         JOIN devices dv ON dv.id = r.device_id
         LEFT JOIN sensitive_decisions d ON d.request_id = r.id
         LEFT JOIN users du ON du.id = d.decided_by
         LEFT JOIN sale_reversals rv ON rv.request_id = r.id
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY r.created_at DESC
         LIMIT $${params.length}`,
        params,
      );
      return rows.map((r) => ({
        id: r.id,
        status: r.status,
        kind: r.payload.kind,
        saleId: r.sale_id,
        saleNo: Number(r.sale_no),
        saleAt: r.sale_at.toISOString(),
        amountXof: Number(r.amount_xof),
        reason: r.reason,
        comment: r.comment,
        lines: r.payload.lines,
        refunds: r.payload.refunds,
        requestedById: r.requested_by,
        requestedByName: r.requested_by_name,
        deviceName: r.device_name,
        requestedAt: r.created_at.toISOString(),
        decidedByName: r.decided_by_name,
        decidedAt: r.decided_at?.toISOString() ?? null,
        decisionComment: r.decision_comment,
        reversalId: r.reversal_id,
      }));
    };
    return client ? run(client) : this.db.withTenant(auth.tenantId, run);
  }

  private async loadSale(client: PoolClient, saleId: string) {
    const { rows } = await client.query<{
      sale_no: string;
      created_at: Date;
      total_xof: string;
      discount_xof: string | null;
    }>(
      `SELECT s.sale_no, s.created_at, s.total_xof, sd.amount_xof AS discount_xof
       FROM sales s LEFT JOIN sale_discounts sd ON sd.sale_id = s.id
       WHERE s.id = $1`,
      [saleId],
    );
    if (!rows[0]) throw new NotFoundError('Vente introuvable');
    const { rows: lines } = await client.query<{
      line_no: number;
      product_name: string;
      quantity: number;
      unit_price_xof: string;
    }>(
      `SELECT line_no, product_name, quantity, unit_price_xof FROM sale_lines
       WHERE sale_id = $1 ORDER BY line_no`,
      [saleId],
    );
    const { rows: pays } = await client.query<{ method: PaymentMethod; amount_xof: string }>(
      'SELECT method, amount_xof FROM sale_payments_effective WHERE sale_id = $1',
      [saleId],
    );
    const paid: Partial<Record<PaymentMethod, number>> = {};
    for (const p of pays) paid[p.method] = Number(p.amount_xof);
    return {
      saleNo: Number(rows[0].sale_no),
      createdAt: rows[0].created_at,
      netXof: Number(rows[0].total_xof),
      grossXof: Number(rows[0].total_xof) + Number(rows[0].discount_xof ?? 0),
      lines: lines.map((l) => ({
        lineNo: l.line_no,
        productName: l.product_name,
        quantity: l.quantity,
        unitPriceXof: Number(l.unit_price_xof),
      })),
      paid,
    };
  }

  /** Quantités et montants déjà rendus ou réservés par une demande en attente. */
  private async reserved(client: PoolClient, saleId: string) {
    const { rows } = await client.query<{ payload: RequestPayload }>(
      `SELECT r.payload FROM sensitive_requests r
       LEFT JOIN sensitive_decisions d ON d.request_id = r.id
       WHERE r.sale_id = $1 AND (d.decision IS NULL OR d.decision = 'approved')`,
      [saleId],
    );
    const quantities = new Map<number, number>();
    const refunds: Partial<Record<PaymentMethod, number>> = {};
    for (const { payload } of rows) {
      for (const l of payload.lines) {
        quantities.set(l.lineNo, (quantities.get(l.lineNo) ?? 0) + l.quantity);
      }
      for (const [m, v] of Object.entries(payload.refunds)) {
        const k = m as PaymentMethod;
        refunds[k] = (refunds[k] ?? 0) + (v ?? 0);
      }
    }
    return { quantities, refunds };
  }
}
