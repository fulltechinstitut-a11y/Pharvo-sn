import { Injectable } from '@nestjs/common';
import {
  CREDIT_DEFAULT_LIMIT_XOF,
  CREDIT_OVERDUE_DAYS_DEFAULT,
  creditAvailable,
  isOverdue,
  oldestUnpaidAt,
  type CreditRepaymentInput,
  type CreditSettings,
  type CustomerInput,
  type SettlementMethod,
} from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { now } from '../access/permissions.service';
import { requireOpenCashSession } from '../cash/open-session';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';

export interface CustomerView {
  id: string;
  fullName: string;
  phone: string;
  address: string | null;
  idNumber: string | null;
  creditLimitXof: number;
  /** Ce que le client doit (ventes à crédit − remboursements). */
  balanceXof: number;
  availableXof: number;
  /** Plus ancienne vente à crédit pas encore remboursée. */
  oldestUnpaidAt: string | null;
  overdue: boolean;
  createdAt: string;
}

export interface CreditEntryView {
  id: string;
  kind: 'sale' | 'repayment' | 'reversal';
  at: string;
  amountXof: number;
  saleNo: number | null;
  method: SettlementMethod | null;
  reference: string | null;
  byName: string;
}

export type CustomerFilter = 'all' | 'debtors' | 'overdue';

interface CustomerRow {
  id: string;
  full_name: string;
  phone: string;
  address: string | null;
  id_number: string | null;
  credit_limit_xof: string;
  created_at: Date;
  balance: string;
}

const CUSTOMER_SELECT = `
  SELECT c.id, c.full_name, c.phone, c.address, c.id_number, c.credit_limit_xof, c.created_at,
         coalesce((SELECT sum(CASE WHEN e.kind = 'sale' THEN e.amount_xof ELSE -e.amount_xof END)
                   FROM customer_credit_entries e WHERE e.customer_id = c.id), 0) AS balance
  FROM customers c`;

/** Chiffres seuls, pour chercher un numéro quelle que soit sa mise en forme. */
const digits = (v: string) => v.replace(/\D/g, '');

/**
 * Clients et crédit client (S6b-1, ADR-0012). Fiches, plafonds, remboursements. Les ventes à
 * crédit sont enregistrées par SalesService, dans la transaction de la vente.
 */
@Injectable()
export class CustomersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
  ) {}

  // --- Réglages ------------------------------------------------------------------------------

  async settings(auth: AuthContext): Promise<CreditSettings> {
    return this.db.withTenant(auth.tenantId, (client) => readSettings(client));
  }

  async updateSettings(auth: AuthContext, next: CreditSettings): Promise<CreditSettings> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      await client.query(`SELECT 1 FROM tenant_settings FOR UPDATE`);
      const before = await readSettings(client);
      if (
        before.defaultLimitXof === next.defaultLimitXof &&
        before.overdueDays === next.overdueDays
      ) {
        return next;
      }
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'settings.credit.update', { before, after: next }),
      );
      await client.query(
        `INSERT INTO tenant_settings (tenant_id, credit_default_limit_xof, credit_overdue_days,
           updated_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id) DO UPDATE
           SET credit_default_limit_xof = EXCLUDED.credit_default_limit_xof,
               credit_overdue_days = EXCLUDED.credit_overdue_days,
               updated_at = now(), updated_by = EXCLUDED.updated_by`,
        [auth.tenantId, next.defaultLimitXof, next.overdueDays, auth.userId],
      );
      return next;
    });
  }

  // --- Fiches --------------------------------------------------------------------------------

  async list(
    auth: AuthContext,
    opts: { q?: string; filter?: CustomerFilter; limit?: number } = {},
  ): Promise<CustomerView[]> {
    const q = opts.q?.trim() ?? '';
    const filter = opts.filter ?? 'all';
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    return this.db.withTenant(auth.tenantId, async (client) => {
      const where: string[] = [];
      const params: unknown[] = [];
      if (q) {
        params.push(`%${q.toLowerCase()}%`);
        const nameCond = `lower(c.full_name) LIKE $${params.length}`;
        const d = digits(q);
        if (d.length >= 3) {
          params.push(`%${d}%`);
          where.push(
            `(${nameCond} OR regexp_replace(c.phone, '\\D', '', 'g') LIKE $${params.length})`,
          );
        } else where.push(nameCond);
      }
      const base = `SELECT * FROM (${CUSTOMER_SELECT}${
        where.length ? ` WHERE ${where.join(' AND ')}` : ''
      }) x`;
      // Débiteurs et retards : les plus anciennes dettes d'abord, sans limite (filtrées ensuite).
      const sql =
        filter === 'all'
          ? `${base} ORDER BY lower(full_name), id LIMIT ${limit}`
          : `${base} WHERE balance > 0 ORDER BY balance DESC, id`;
      const { rows } = await client.query<CustomerRow>(sql, params);
      const views = await this.views(client, rows);
      return (filter === 'overdue' ? views.filter((v) => v.overdue) : views).slice(0, limit);
    });
  }

  async get(auth: AuthContext, id: string): Promise<CustomerView & { entries: CreditEntryView[] }> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const view = await this.loadOne(client, id);
      const { rows } = await client.query<{
        id: string;
        kind: 'sale' | 'repayment' | 'reversal';
        created_at: Date;
        amount_xof: string;
        sale_no: string | null;
        method: SettlementMethod | null;
        reference: string | null;
        by_name: string;
      }>(
        `SELECT e.id, e.kind, e.created_at, e.amount_xof, s.sale_no, e.method, e.reference,
                u.full_name AS by_name
         FROM customer_credit_entries e
         JOIN users u ON u.id = e.created_by
         LEFT JOIN sales s ON s.id = e.sale_id
         WHERE e.customer_id = $1
         ORDER BY e.created_at DESC, e.id
         LIMIT 200`,
        [id],
      );
      return {
        ...view,
        entries: rows.map((r) => ({
          id: r.id,
          kind: r.kind,
          at: r.created_at.toISOString(),
          amountXof: Number(r.amount_xof),
          saleNo: r.sale_no === null ? null : Number(r.sale_no),
          method: r.method,
          reference: r.reference,
          byName: r.by_name,
        })),
      };
    });
  }

  async create(auth: AuthContext, input: CustomerInput): Promise<CustomerView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { defaultLimitXof } = await readSettings(client);
      const op = governanceOp(auth, 'customer.create', {
        ...input,
        creditLimitXof: defaultLimitXof,
      });
      await this.journal.appendWith(client, auth.tenantId, op);
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO customers (tenant_id, full_name, phone, address, id_number, credit_limit_xof,
           created_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8) RETURNING id`,
        [
          auth.tenantId,
          input.fullName,
          input.phone,
          input.address,
          input.idNumber,
          defaultLimitXof,
          auth.userId,
          now(),
        ],
      );
      return this.loadOne(client, rows[0]!.id);
    });
  }

  async update(auth: AuthContext, id: string, input: CustomerInput): Promise<CustomerView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const before = await this.lockRow(client, id);
      const prev = {
        fullName: before.full_name,
        phone: before.phone,
        address: before.address,
        idNumber: before.id_number,
      };
      if (JSON.stringify(prev) !== JSON.stringify(input)) {
        await this.journal.appendWith(
          client,
          auth.tenantId,
          governanceOp(auth, 'customer.update', { customerId: id, before: prev, after: input }),
        );
        await client.query(
          `UPDATE customers SET full_name = $2, phone = $3, address = $4, id_number = $5,
             updated_at = $6 WHERE id = $1`,
          [id, input.fullName, input.phone, input.address, input.idNumber, now()],
        );
      }
      return this.loadOne(client, id);
    });
  }

  async setLimit(
    auth: AuthContext,
    id: string,
    creditLimitXof: number,
    reason: string,
  ): Promise<CustomerView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const before = await this.lockRow(client, id);
      const prev = Number(before.credit_limit_xof);
      if (prev !== creditLimitXof) {
        await this.journal.appendWith(
          client,
          auth.tenantId,
          governanceOp(
            auth,
            'customer.credit_limit',
            { customerId: id, before: prev, after: creditLimitXof },
            reason,
          ),
        );
        await client.query(
          `UPDATE customers SET credit_limit_xof = $2, updated_at = $3 WHERE id = $1`,
          [id, creditLimitXof, now()],
        );
      }
      return this.loadOne(client, id);
    });
  }

  // --- Remboursements ------------------------------------------------------------------------

  async repay(
    auth: AuthContext,
    customerId: string,
    input: CreditRepaymentInput,
  ): Promise<CustomerView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const already = await client.query<{ customer_id: string; created_by: string }>(
        `SELECT customer_id, created_by FROM customer_credit_entries WHERE id = $1`,
        [input.clientRepaymentId],
      );
      if (already.rowCount) {
        const r = already.rows[0]!;
        if (r.customer_id !== customerId || r.created_by !== auth.userId) {
          throw new ConflictError('Identifiant de remboursement déjà utilisé');
        }
        return this.loadOne(client, customerId);
      }
      const cashSessionId = await requireOpenCashSession(
        client,
        auth,
        'Ouvrez votre caisse avant d’encaisser un remboursement',
      );
      await this.lockRow(client, customerId);
      const balance = await this.balance(client, customerId);
      if (balance === 0) throw new ValidationError('Ce client ne doit rien');
      if (input.amountXof > balance) {
        throw new ValidationError(`Le client doit seulement ${balance} F`);
      }
      const op = {
        ...governanceOp(auth, 'customer.repayment', {
          customerId,
          method: input.method,
          reference: input.reference,
          balanceBeforeXof: balance,
        }),
        id: input.clientRepaymentId,
        cashSessionId,
        amountXof: input.amountXof,
      };
      await this.journal.appendWith(client, auth.tenantId, op);
      await client.query(
        `INSERT INTO customer_credit_entries (id, tenant_id, customer_id, kind, amount_xof, method,
           reference, cash_session_id, created_by, created_at)
         VALUES ($1, $2, $3, 'repayment', $4, $5, $6, $7, $8, $9)`,
        [
          op.id,
          auth.tenantId,
          customerId,
          input.amountXof,
          input.method,
          input.reference,
          cashSessionId,
          auth.userId,
          now(),
        ],
      );
      return this.loadOne(client, customerId);
    });
  }

  // --- Lecture -------------------------------------------------------------------------------

  private async lockRow(client: PoolClient, id: string) {
    const { rows } = await client.query<{
      full_name: string;
      phone: string;
      address: string | null;
      id_number: string | null;
      credit_limit_xof: string;
    }>(
      `SELECT full_name, phone, address, id_number, credit_limit_xof FROM customers
       WHERE id = $1 FOR UPDATE`,
      [id],
    );
    if (!rows[0]) throw new NotFoundError('Client introuvable');
    return rows[0];
  }

  private async balance(client: PoolClient, id: string): Promise<number> {
    const { rows } = await client.query<{ balance: string }>(
      `SELECT coalesce(sum(CASE WHEN kind = 'sale' THEN amount_xof ELSE -amount_xof END), 0)
         AS balance
       FROM customer_credit_entries WHERE customer_id = $1`,
      [id],
    );
    return Number(rows[0]!.balance);
  }

  private async loadOne(client: PoolClient, id: string): Promise<CustomerView> {
    const { rows } = await client.query<CustomerRow>(`${CUSTOMER_SELECT} WHERE c.id = $1`, [id]);
    if (!rows[0]) throw new NotFoundError('Client introuvable');
    return (await this.views(client, rows))[0]!;
  }

  private async views(client: PoolClient, rows: CustomerRow[]): Promise<CustomerView[]> {
    if (!rows.length) return [];
    const { overdueDays } = await readSettings(client);
    const debtorIds = rows.filter((r) => Number(r.balance) > 0).map((r) => r.id);
    const debts = new Map<string, { at: string; amountXof: number }[]>();
    const repaid = new Map<string, number>();
    if (debtorIds.length) {
      const { rows: entries } = await client.query<{
        customer_id: string;
        kind: 'sale' | 'repayment' | 'reversal';
        amount_xof: string;
        created_at: Date;
      }>(
        `SELECT customer_id, kind, amount_xof, created_at FROM customer_credit_entries
         WHERE customer_id = ANY($1::uuid[])`,
        [debtorIds],
      );
      for (const e of entries) {
        if (e.kind === 'sale') {
          const list = debts.get(e.customer_id) ?? [];
          list.push({ at: e.created_at.toISOString(), amountXof: Number(e.amount_xof) });
          debts.set(e.customer_id, list);
        } else {
          repaid.set(e.customer_id, (repaid.get(e.customer_id) ?? 0) + Number(e.amount_xof));
        }
      }
    }
    const at = now();
    return rows.map((r) => {
      const balance = Number(r.balance);
      const limit = Number(r.credit_limit_xof);
      const oldest =
        balance > 0 ? oldestUnpaidAt(debts.get(r.id) ?? [], repaid.get(r.id) ?? 0) : null;
      return {
        id: r.id,
        fullName: r.full_name,
        phone: r.phone,
        address: r.address,
        idNumber: r.id_number,
        creditLimitXof: limit,
        balanceXof: balance,
        availableXof: creditAvailable(limit, balance),
        oldestUnpaidAt: oldest,
        overdue: isOverdue(oldest, overdueDays, at),
        createdAt: r.created_at.toISOString(),
      };
    });
  }
}

async function readSettings(client: PoolClient): Promise<CreditSettings> {
  const { rows } = await client.query<{
    credit_default_limit_xof: string;
    credit_overdue_days: number;
  }>(`SELECT credit_default_limit_xof, credit_overdue_days FROM tenant_settings`);
  return {
    defaultLimitXof: rows[0] ? Number(rows[0].credit_default_limit_xof) : CREDIT_DEFAULT_LIMIT_XOF,
    overdueDays: rows[0]?.credit_overdue_days ?? CREDIT_OVERDUE_DAYS_DEFAULT,
  };
}
