import { Injectable } from '@nestjs/common';
import {
  dakarToday,
  offlineSaleAmounts,
  regulatorySchema,
  saleInputSchema,
  stockShortage,
  type OfflineIssueView,
  type OfflineRecordInput,
  type OfflineRejectInput,
} from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { now, PermissionsService } from '../access/permissions.service';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { StockService } from '../catalog/stock.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';
import { ORIGIN_SESSION_SQL } from './offline-attribution';
import { OFFLINE_SESSION_ID } from './offline-sync.service';
import { SalesService } from './sales.service';

export interface OpenCashSessionOption {
  id: string;
  drawerName: string;
  userName: string;
  deviceName: string;
}

interface IssueRow {
  id: string;
  status: 'conflict' | 'rejected';
  code: string;
  message: string;
  payload: unknown;
  client_created_at: Date;
  created_at: Date;
  user_id: string;
  user_name: string;
  user_is_owner: boolean;
  user_mfa: boolean;
  device_id: string;
  device_name: string;
  origin_id: string | null;
  origin_status: 'open' | 'closed' | null;
  origin_drawer: string | null;
  decision: 'recorded' | 'rejected' | null;
  reason: string | null;
  decided_by_name: string | null;
  decided_at: Date | null;
  sale_no: string | null;
  adjusted: boolean | null;
}

const ISSUE_SELECT = `
  SELECT i.id, i.status, i.code, i.message, i.payload, i.client_created_at, i.created_at,
         i.user_id, u.full_name AS user_name, u.is_owner AS user_is_owner,
         (u.mfa_enabled_at IS NOT NULL) AS user_mfa,
         i.device_id, dv.name AS device_name,
         o.id AS origin_id, o.status AS origin_status, od.name AS origin_drawer,
         d.decision, d.reason, du.full_name AS decided_by_name, d.created_at AS decided_at,
         s.sale_no, (d.adjustment_operation_id IS NOT NULL) AS adjusted
  FROM offline_sale_issues i
  JOIN users u ON u.id = i.user_id
  JOIN devices dv ON dv.id = i.device_id
  LEFT JOIN cash_sessions o ON o.id = ${ORIGIN_SESSION_SQL}
  LEFT JOIN cash_drawers od ON od.id = o.drawer_id
  LEFT JOIN offline_sale_decisions d ON d.issue_id = i.id
  LEFT JOIN users du ON du.id = d.decided_by
  LEFT JOIN sales s ON s.id = d.sale_id`;

/**
 * Résolution au back-office des ventes hors-ligne en conflit ou rejetées (S10, 2e lot ;
 * ADR-0024). Le titulaire ou une personne ayant `offline_sales:validate` décide, jamais
 * l'auteur de la vente : enregistrer au nom du caissier (le manque de stock est couvert par une
 * régularisation tracée), ou rejeter avec un motif. Une seule décision, figée.
 */
@Injectable()
export class OfflineIssuesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly perms: PermissionsService,
    private readonly journal: JournalService,
    private readonly sales: SalesService,
    private readonly stock: StockService,
  ) {}

  async list(
    auth: AuthContext,
    filter: { pending: boolean; limit: number },
  ): Promise<{ issues: OfflineIssueView[]; openSessions: OpenCashSessionOption[] }> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<IssueRow>(
        `${ISSUE_SELECT}
         ${filter.pending ? 'WHERE d.issue_id IS NULL' : ''}
         ORDER BY (d.issue_id IS NULL) DESC, i.client_created_at DESC LIMIT $1`,
        [filter.limit],
      );
      const { rows: open } = await client.query<{
        id: string;
        drawer_name: string;
        user_name: string;
        device_name: string;
      }>(
        `SELECT s.id, d.name AS drawer_name, u.full_name AS user_name, dv.name AS device_name
         FROM cash_sessions s JOIN cash_drawers d ON d.id = s.drawer_id
         JOIN users u ON u.id = s.user_id JOIN devices dv ON dv.id = s.device_id
         WHERE s.status = 'open' ORDER BY d.name`,
      );
      return {
        issues: await this.views(client, rows),
        openSessions: open.map((s) => ({
          id: s.id,
          drawerName: s.drawer_name,
          userName: s.user_name,
          deviceName: s.device_name,
        })),
      };
    });
  }

  async get(auth: AuthContext, id: string): Promise<OfflineIssueView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const view = await this.getWith(client, id);
      if (!view) throw new NotFoundError('Vente hors-ligne introuvable');
      return view;
    });
  }

  /** Enregistre la vente au nom du caissier, dans la caisse d'origine ou une caisse ouverte. */
  async record(
    auth: AuthContext,
    id: string,
    input: OfflineRecordInput,
  ): Promise<OfflineIssueView> {
    const issue = await this.precheck(auth, id);
    const cashSessionId =
      input.cashSessionId ?? (issue.origin_status === 'open' ? issue.origin_id : null);
    if (!cashSessionId) {
      throw new ValidationError(
        'La caisse d’origine est fermée : choisissez une caisse ouverte pour recevoir la vente',
      );
    }
    const sale = saleInputSchema.parse(issue.payload);
    const at = issue.client_created_at.toISOString();
    const cashier: AuthContext = {
      tenantId: auth.tenantId,
      userId: issue.user_id,
      sessionId: OFFLINE_SESSION_ID,
      deviceId: issue.device_id,
      isOwner: issue.user_is_owner,
      mfaVerified: true,
      mfaEnrolled: issue.user_mfa,
      passwordChangeRequired: false,
    };
    let adjustmentOperationId: string | null = null;
    const day = new Intl.DateTimeFormat('fr-FR', {
      timeZone: 'Africa/Dakar',
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(issue.client_created_at);
    await this.sales.create(cashier, sale, {
      at,
      resolution: {
        cashSessionId,
        decider: auth,
        coverShortage: async (client, s) => {
          const recorded = await this.stock.recordWith(client, auth, {
            type: 'adjustment',
            reason: `Vente hors-ligne du ${day} (${issue.user_name}) : boîte remise, stock corrigé`,
            lines: [{ lotId: s.lotId, quantity: s.missing }],
          });
          // Une opération par produit manquant ; la décision garde la première.
          adjustmentOperationId ??= recorded.operationId;
        },
        after: (client) =>
          this.decide(client, auth, issue, {
            decision: 'recorded',
            reason: input.note,
            cashSessionId,
            adjustmentOperationId,
          }),
      },
    });
    return this.get(auth, id);
  }

  /** Rejette la vente avec un motif ; l'argent reste à justifier dans la caisse d'origine. */
  async reject(
    auth: AuthContext,
    id: string,
    input: OfflineRejectInput,
  ): Promise<OfflineIssueView> {
    const issue = await this.precheck(auth, id);
    await this.db.withTenant(auth.tenantId, (client) =>
      this.decide(client, auth, issue, {
        decision: 'rejected',
        reason: input.reason,
        cashSessionId: null,
        adjustmentOperationId: null,
      }),
    );
    return this.get(auth, id);
  }

  /** Droit, personne différente de l'auteur, pas encore décidée. */
  private async precheck(auth: AuthContext, id: string): Promise<IssueRow> {
    await this.perms.require(auth, 'offline_sales', 'validate');
    const issue = await this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<IssueRow>(`${ISSUE_SELECT} WHERE i.id = $1`, [id]);
      return rows[0];
    });
    if (!issue) throw new NotFoundError('Vente hors-ligne introuvable');
    if (issue.decision) throw new ConflictError('Cette vente a déjà été traitée');
    if (issue.user_id === auth.userId) {
      return this.perms.deny(
        auth,
        { module: 'offline_sales', action: 'validate', reason: 'self_validation', issueId: id },
        'Une autre personne doit décider pour une vente que vous avez faite',
      );
    }
    return issue;
  }

  private async decide(
    client: PoolClient,
    auth: AuthContext,
    issue: IssueRow,
    d: {
      decision: 'recorded' | 'rejected';
      reason: string | null;
      cashSessionId: string | null;
      adjustmentOperationId: string | null;
    },
  ): Promise<void> {
    const { totalXof } = offlineSaleAmounts(saleInputSchema.parse(issue.payload).payments);
    const op = {
      ...governanceOp(
        auth,
        d.decision === 'recorded' ? 'offline_sale.record' : 'offline_sale.reject',
        {
          saleId: issue.id,
          cashierId: issue.user_id,
          issueStatus: issue.status,
          issueCode: issue.code,
          cashSessionId: d.cashSessionId,
          adjustmentOperationId: d.adjustmentOperationId,
        },
        d.reason,
      ),
      amountXof: totalXof,
    };
    await this.journal.appendWith(client, auth.tenantId, op);
    const inserted = await client.query(
      `INSERT INTO offline_sale_decisions (issue_id, tenant_id, decision, reason, sale_id,
         cash_session_id, adjustment_operation_id, decided_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (issue_id) DO NOTHING`,
      [
        issue.id,
        auth.tenantId,
        d.decision,
        d.reason,
        d.decision === 'recorded' ? issue.id : null,
        d.cashSessionId,
        d.adjustmentOperationId,
        auth.userId,
        now(),
      ],
    );
    if (!inserted.rowCount) throw new ConflictError('Cette vente a déjà été traitée');
  }

  private async getWith(client: PoolClient, id: string): Promise<OfflineIssueView | undefined> {
    const { rows } = await client.query<IssueRow>(`${ISSUE_SELECT} WHERE i.id = $1`, [id]);
    return (await this.views(client, rows))[0];
  }

  private async views(client: PoolClient, rows: IssueRow[]): Promise<OfflineIssueView[]> {
    const sales = rows.map((r) => saleInputSchema.safeParse(r.payload).data ?? null);
    const productIds = [
      ...new Set(sales.flatMap((s) => (s ? s.lines.map((l) => l.productId) : []))),
    ];
    const today = dakarToday();
    const { rows: products } = await client.query<{
      id: string;
      name: string;
      regulatory: unknown;
      usable: string;
    }>(
      `SELECT p.id, p.name, p.regulatory,
              coalesce((SELECT sum(b.quantity) FROM lot_balances b
                        WHERE b.product_id = p.id AND b.quantity > 0
                          AND b.expires_on >= $2::date), 0) AS usable
       FROM products p WHERE p.id = ANY($1::uuid[])`,
      [productIds, today],
    );
    const byId = new Map(products.map((p) => [p.id, p]));
    return rows.map((r, i) => {
      const sale = sales[i];
      const payments = sale?.payments ?? [];
      const amounts = offlineSaleAmounts(payments);
      return {
        id: r.id,
        status: r.status,
        code: r.code,
        message: r.message,
        clientCreatedAt: r.client_created_at.toISOString(),
        receivedAt: r.created_at.toISOString(),
        userId: r.user_id,
        userName: r.user_name,
        deviceName: r.device_name,
        totalXof: amounts.totalXof,
        cashXof: amounts.cashXof,
        payments: payments.map((p) => ({
          method: p.method,
          amountXof: p.amountXof,
          reference: p.reference ?? null,
        })),
        lines: (sale?.lines ?? []).map((l) => {
          const p = byId.get(l.productId);
          const usableNow = Number(p?.usable ?? 0);
          return {
            productId: l.productId,
            productName: p?.name ?? 'Produit inconnu',
            quantity: l.quantity,
            unitPriceXof: l.unitPriceXof,
            prescriptionRequired:
              regulatorySchema.safeParse(p?.regulatory).data?.prescriptionRequired ?? false,
            usableNow,
            shortage: r.decision ? 0 : stockShortage(l.quantity, usableNow),
          };
        }),
        hasDiscount: Boolean(sale?.discount),
        origin:
          r.origin_id && r.origin_drawer
            ? {
                cashSessionId: r.origin_id,
                drawerName: r.origin_drawer,
                open: r.origin_status === 'open',
              }
            : null,
        decision: r.decision
          ? {
              decision: r.decision,
              reason: r.reason,
              decidedByName: r.decided_by_name ?? '',
              decidedAt: r.decided_at!.toISOString(),
              saleNo: r.sale_no === null ? null : Number(r.sale_no),
              adjusted: r.adjusted === true,
            }
          : null,
      };
    });
  }
}
