import { Injectable } from '@nestjs/common';
import {
  correctionLowersCash,
  evaluatePermission,
  paymentCorrectionSettingsOf,
  type PaymentCorrectionInput,
  type PaymentCorrectionSettings,
  type SettlementMethod,
} from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { now, PermissionsService } from '../access/permissions.service';
import { CashService } from '../cash/cash.service';
import { requireOpenCashSession } from '../cash/open-session';
import {
  ApprovalRequiredError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { AccessLogService } from '../identity/access-log.service';
import { AuthService } from '../identity/auth.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';

export interface PaymentCorrectionView {
  id: string;
  saleId: string;
  saleNo: number;
  fromMethod: SettlementMethod;
  toMethod: SettlementMethod;
  amountXof: number;
  reference: string | null;
  reason: string;
  comment: string | null;
  createdById: string;
  createdByName: string;
  approvedByName: string | null;
  drawerName: string;
  createdAt: string;
}

/** Ticket à corriger, tel que le poste le montre. */
export interface CorrectableSale {
  saleId: string;
  saleNo: number;
  createdAt: string;
  totalXof: number;
  /** Paiements après corrections, hors crédit. */
  payments: Partial<Record<SettlementMethod, number>>;
  creditXof: number;
  /** Null si la correction est possible ; sinon la raison, à afficher telle quelle. */
  blocked: string | null;
  reasons: string[];
  corrections: PaymentCorrectionView[];
}

type Outcome<T> = { ok: true; value: T } | { ok: false; error: Error };

const SELECT = `
  SELECT c.id, c.sale_id, s.sale_no, c.from_method, c.to_method, c.amount_xof, c.reference,
         c.reason, c.comment, c.created_by, u.full_name AS created_by_name,
         a.full_name AS approved_by_name, d.name AS drawer_name, c.created_at
  FROM sale_payment_corrections c
  JOIN sales s ON s.id = c.sale_id
  JOIN cash_sessions cs ON cs.id = c.cash_session_id
  JOIN cash_drawers d ON d.id = cs.drawer_id
  JOIN users u ON u.id = c.created_by
  LEFT JOIN users a ON a.id = c.approved_by`;

interface Row {
  id: string;
  sale_id: string;
  sale_no: string;
  from_method: SettlementMethod;
  to_method: SettlementMethod;
  amount_xof: string;
  reference: string | null;
  reason: string;
  comment: string | null;
  created_by: string;
  created_by_name: string;
  approved_by_name: string | null;
  drawer_name: string;
  created_at: Date;
}

const view = (r: Row): PaymentCorrectionView => ({
  id: r.id,
  saleId: r.sale_id,
  saleNo: Number(r.sale_no),
  fromMethod: r.from_method,
  toMethod: r.to_method,
  amountXof: Number(r.amount_xof),
  reference: r.reference,
  reason: r.reason,
  comment: r.comment,
  createdById: r.created_by,
  createdByName: r.created_by_name,
  approvedByName: r.approved_by_name,
  drawerName: r.drawer_name,
  createdAt: r.created_at.toISOString(),
});

/**
 * Correction du moyen de paiement (PRD Epic E ; ADR-0021). Seulement pour un ticket de la session
 * de caisse ouverte de la personne, sur ce poste. Quand les espèces baissent, une autre personne
 * habilitée (payment_correction:validate) valide sur place. Le crédit n'est jamais corrigé ici,
 * ni un ticket déjà annulé, remboursé ou en attente de l'être.
 */
@Injectable()
export class PaymentCorrectionsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
    private readonly perms: PermissionsService,
    private readonly auth: AuthService,
    private readonly accessLog: AccessLogService,
    private readonly cash: CashService,
  ) {}

  // --- Réglages ------------------------------------------------------------------------------

  async settings(auth: AuthContext): Promise<PaymentCorrectionSettings> {
    return this.db.withTenant(auth.tenantId, (client) => this.settingsWith(client));
  }

  private async settingsWith(client: PoolClient): Promise<PaymentCorrectionSettings> {
    const { rows } = await client.query<{ payment_correction_settings: unknown }>(
      'SELECT payment_correction_settings FROM tenant_settings',
    );
    return paymentCorrectionSettingsOf(rows[0]?.payment_correction_settings);
  }

  async updateSettings(
    auth: AuthContext,
    input: PaymentCorrectionSettings,
  ): Promise<PaymentCorrectionSettings> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const before = await this.settingsWith(client);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'settings.payment_corrections.update', { before, after: input }),
      );
      await client.query(
        `INSERT INTO tenant_settings (tenant_id, payment_correction_settings, updated_at,
           updated_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id) DO UPDATE
           SET payment_correction_settings = $2, updated_at = $3, updated_by = $4`,
        [auth.tenantId, JSON.stringify(input), now(), auth.userId],
      );
      return input;
    });
  }

  // --- Ticket --------------------------------------------------------------------------------

  /** Ticket vu depuis le poste : paiements actuels et ce qui empêche de le corriger. */
  async forSale(auth: AuthContext, saleId: string): Promise<CorrectableSale> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const sale = await this.loadSale(client, saleId);
      const { rows: open } = await client.query<{ id: string; device_id: string }>(
        `SELECT id, device_id FROM cash_sessions WHERE user_id = $1 AND status = 'open'`,
        [auth.userId],
      );
      const settings = await this.settingsWith(client);
      return {
        saleId,
        saleNo: sale.saleNo,
        createdAt: sale.createdAt.toISOString(),
        totalXof: sale.totalXof,
        payments: sale.payments,
        creditXof: sale.creditXof,
        blocked: await this.blocked(client, sale, open[0] ?? null, auth),
        reasons: settings.reasons,
        corrections: await this.listWith(client, { saleId }),
      };
    });
  }

  private async loadSale(client: PoolClient, saleId: string) {
    const { rows } = await client.query<{
      sale_no: string;
      created_at: Date;
      total_xof: string;
      cash_session_id: string;
    }>('SELECT sale_no, created_at, total_xof, cash_session_id FROM sales WHERE id = $1', [saleId]);
    if (!rows[0]) throw new NotFoundError('Ticket introuvable');
    const { rows: pays } = await client.query<{ method: SettlementMethod; amount_xof: string }>(
      'SELECT method, amount_xof FROM sale_payments_effective WHERE sale_id = $1',
      [saleId],
    );
    const payments: Partial<Record<SettlementMethod, number>> = {};
    for (const p of pays) payments[p.method] = Number(p.amount_xof);
    const { rows: credit } = await client.query<{ amount: string }>(
      `SELECT coalesce(sum(amount_xof), 0) AS amount FROM customer_credit_entries
       WHERE sale_id = $1 AND kind = 'sale'`,
      [saleId],
    );
    return {
      id: saleId,
      saleNo: Number(rows[0].sale_no),
      createdAt: rows[0].created_at,
      totalXof: Number(rows[0].total_xof),
      cashSessionId: rows[0].cash_session_id,
      payments,
      creditXof: Number(credit[0]!.amount),
    };
  }

  private async blocked(
    client: PoolClient,
    sale: { id: string; cashSessionId: string },
    open: { id: string; device_id: string } | null,
    auth: AuthContext,
  ): Promise<string | null> {
    if (!open || open.id !== sale.cashSessionId) {
      return 'Seuls les tickets de votre caisse encore ouverte peuvent être corrigés';
    }
    if (open.device_id !== auth.deviceId) {
      return 'Votre caisse est ouverte sur un autre poste : corrigez depuis ce poste';
    }
    const { rows } = await client.query<{ n: string }>(
      `SELECT (SELECT count(*) FROM sale_reversals WHERE sale_id = $1)
            + (SELECT count(*) FROM sensitive_requests r
               WHERE r.sale_id = $1 AND r.type = 'sale_reversal'
                 AND NOT EXISTS (SELECT 1 FROM sensitive_decisions d WHERE d.request_id = r.id))
            AS n`,
      [sale.id],
    );
    if (Number(rows[0]!.n) > 0) {
      return 'Ce ticket a été annulé, remboursé ou a une demande en cours : il ne peut plus être corrigé';
    }
    return null;
  }

  // --- Correction ----------------------------------------------------------------------------

  async create(
    auth: AuthContext,
    saleId: string,
    input: PaymentCorrectionInput,
  ): Promise<PaymentCorrectionView> {
    const outcome = await this.db.withTenant(
      auth.tenantId,
      async (client): Promise<Outcome<string>> => {
        const already = await client.query<{ created_by: string; sale_id: string }>(
          'SELECT created_by, sale_id FROM sale_payment_corrections WHERE id = $1',
          [input.clientCorrectionId],
        );
        if (already.rowCount) {
          const prev = already.rows[0]!;
          if (prev.created_by !== auth.userId || prev.sale_id !== saleId) {
            throw new ConflictError('Identifiant de correction déjà utilisé');
          }
          return { ok: true, value: input.clientCorrectionId };
        }
        const decision = await this.perms.check(auth, 'payment_correction', 'create', {
          amountXof: input.amountXof,
        });
        if (!decision.allowed) {
          await this.accessLog.recordWith(client, auth.tenantId, {
            event: 'access.denied',
            userId: auth.userId,
            deviceId: auth.deviceId,
            sessionId: auth.sessionId,
            detail: { module: 'payment_correction', reason: decision.reason, saleId },
          });
          return {
            ok: false,
            error: new ForbiddenError(
              decision.reason === 'amount_exceeded'
                ? 'Montant au-delà de ce que votre rôle permet de corriger'
                : 'Vous n’avez pas le droit de corriger un moyen de paiement',
            ),
          };
        }
        const sessionId = await requireOpenCashSession(
          client,
          auth,
          'Ouvrez votre caisse avant de corriger un ticket',
        );
        // Une correction à la fois par ticket. Verrou applicatif : la table des ventes est figée
        // (pas de droit UPDATE, donc pas de SELECT … FOR UPDATE).
        await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
          `payment-correction:${saleId}`,
        ]);
        const sale = await this.loadSale(client, saleId);
        const why = await this.blocked(
          client,
          sale,
          { id: sessionId, device_id: auth.deviceId },
          auth,
        );
        if (why) throw new ConflictError(why);
        const settings = await this.settingsWith(client);
        if (!settings.reasons.includes(input.reason)) {
          throw new ValidationError('Motif inconnu : choisissez-en un dans la liste');
        }
        const available = sale.payments[input.fromMethod] ?? 0;
        if (input.amountXof > available) {
          throw new ValidationError(
            available
              ? `Le ticket ne compte que ${available} F dans le moyen d’origine`
              : 'Ce moyen ne figure pas sur le ticket',
          );
        }

        let approvedBy: string | null = null;
        if (correctionLowersCash(input.fromMethod, input.toMethod)) {
          const [session] = await this.cash.load(client, [sessionId]);
          if (input.amountXof > session!.totals.expectedCashXof) {
            throw new ValidationError(
              `Il n’y a que ${session!.totals.expectedCashXof} F d’espèces attendus dans la caisse`,
            );
          }
          if (!auth.isOwner) {
            const result = await this.approver(client, auth, input);
            if (!result.ok) return result;
            approvedBy = result.value;
          }
        }

        const op = {
          ...governanceOp(
            auth,
            'sale.payment_corrected',
            {
              saleId,
              fromMethod: input.fromMethod,
              toMethod: input.toMethod,
              reference: input.reference ?? null,
              comment: input.comment ?? null,
              approvedBy,
            },
            input.reason,
          ),
          id: input.clientCorrectionId,
          cashSessionId: sessionId,
          amountXof: input.amountXof,
          linkedOperationId: saleId,
        };
        await this.journal.appendWith(client, auth.tenantId, op);
        await client.query(
          `INSERT INTO sale_payment_corrections (id, tenant_id, sale_id, cash_session_id,
             from_method, to_method, amount_xof, reference, reason, comment, created_by,
             approved_by, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            op.id,
            auth.tenantId,
            saleId,
            sessionId,
            input.fromMethod,
            input.toMethod,
            input.amountXof,
            input.reference ?? null,
            input.reason,
            input.comment ?? null,
            auth.userId,
            approvedBy,
            now(),
          ],
        );
        return { ok: true, value: op.id };
      },
    );
    if (!outcome.ok) throw outcome.error;
    const [created] = await this.list(auth, { id: outcome.value });
    return created!;
  }

  /** Validation sur place : une autre personne, habilitée pour ce montant. */
  private async approver(
    client: PoolClient,
    auth: AuthContext,
    input: PaymentCorrectionInput,
  ): Promise<Outcome<string>> {
    const approver = input.approver;
    if (!approver) {
      throw new ApprovalRequiredError(
        'Les espèces attendues baissent : une autre personne habilitée doit valider',
        'payment_correction_approval_required',
      );
    }
    const refuse = async (reason: string, message: string): Promise<Outcome<string>> => {
      await this.accessLog.recordWith(client, auth.tenantId, {
        event: 'sale.payment_correction_refused',
        userId: auth.userId,
        deviceId: auth.deviceId,
        sessionId: auth.sessionId,
        detail: { approverLogin: approver.login, reason, amountXof: input.amountXof },
      });
      return { ok: false, error: new ForbiddenError(message) };
    };
    const check = await this.auth.verifyCosignerWith(client, approver.login, approver.secret);
    if (!check.ok) {
      return refuse(
        check.reason,
        check.reason === 'locked'
          ? 'Compte de la personne qui valide verrouillé temporairement'
          : 'Identifiant ou code de la personne qui valide incorrect',
      );
    }
    if (check.userId === auth.userId) {
      return refuse('self', 'La personne qui valide doit être une autre personne');
    }
    if (!check.isOwner) {
      const at = now();
      const eff = await this.perms.effectiveWith(
        client,
        { userId: check.userId, isOwner: false },
        at,
      );
      const allowed = evaluatePermission(eff.permissions, 'payment_correction', 'validate', {
        now: at,
        deviceId: auth.deviceId,
        activeGroupIds: eff.activeGroups.map((g) => g.id),
        amountXof: input.amountXof,
      }).allowed;
      if (!allowed) {
        return refuse('no_permission', "Ce compte n'est pas habilité à valider cette correction");
      }
    }
    return { ok: true, value: check.userId };
  }

  async list(
    auth: AuthContext,
    filter: { id?: string; saleId?: string; createdBy?: string; limit?: number },
  ): Promise<PaymentCorrectionView[]> {
    return this.db.withTenant(auth.tenantId, (client) => this.listWith(client, filter));
  }

  private async listWith(
    client: PoolClient,
    filter: { id?: string; saleId?: string; createdBy?: string; limit?: number },
  ): Promise<PaymentCorrectionView[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.id) {
      params.push(filter.id);
      where.push(`c.id = $${params.length}`);
    }
    if (filter.saleId) {
      params.push(filter.saleId);
      where.push(`c.sale_id = $${params.length}`);
    }
    if (filter.createdBy) {
      params.push(filter.createdBy);
      where.push(`c.created_by = $${params.length}`);
    }
    params.push(filter.limit ?? 100);
    const { rows } = await client.query<Row>(
      `${SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY c.created_at DESC LIMIT $${params.length}`,
      params,
    );
    return rows.map(view);
  }
}
