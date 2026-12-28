import { Injectable } from '@nestjs/common';
import {
  dakarToday,
  PAYMENT_METHODS,
  type PaymentMethod,
  type SalesRegisterDay,
  type SalesRegisterDayTotal,
  type SalesRegisterInput,
} from '@pharvo/domain';
import { now, PermissionsService } from '../access/permissions.service';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';

interface Row {
  id: string;
  customer_name: string | null;
  customer_phone: string | null;
  items: string;
  amount_xof: string;
  payment_method: PaymentMethod;
  sale_no: string | null;
  sale_total: string | null;
  created_by: string;
  created_by_name: string;
  created_at: Date;
  cancelled_at: Date | null;
  cancelled_by_name: string | null;
  cancel_reason: string | null;
}

/** Registre des ventes (ADR-0035) : cahier de contrôle, sans effet sur la caisse ni le stock. */
@Injectable()
export class SalesRegisterService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
    private readonly perms: PermissionsService,
  ) {}

  /** Tout le registre : contrôle des caisses de l'équipe. Sinon : ses propres lignes. */
  private async access(auth: AuthContext) {
    const validate = (await this.perms.check(auth, 'cash_session', 'validate')).allowed;
    const view = await this.perms.check(auth, 'cash_session', 'view');
    return {
      everyone: auth.isOwner || validate || (view.allowed && view.scope !== 'own'),
      canCancelAll: auth.isOwner || validate,
    };
  }

  async day(auth: AuthContext, day: string): Promise<SalesRegisterDay> {
    const access = await this.access(auth);
    const who = access.everyone ? null : auth.userId;
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<Row>(
        `SELECT e.id, e.customer_name, e.customer_phone, e.items, e.amount_xof, e.payment_method,
                e.sale_no, s.total_xof AS sale_total, e.created_by, u.full_name AS created_by_name,
                e.created_at, e.cancelled_at, x.full_name AS cancelled_by_name, e.cancel_reason
         FROM sales_register_entries e
         JOIN users u ON u.id = e.created_by
         LEFT JOIN users x ON x.id = e.cancelled_by
         LEFT JOIN sales s ON s.tenant_id = e.tenant_id AND s.sale_no = e.sale_no
         WHERE e.entry_day = $1::date AND ($2::uuid IS NULL OR e.created_by = $2)
         ORDER BY e.created_at, e.id`,
        [day, who],
      );
      // Dakar est à UTC+0 toute l'année : le jour calendaire va de minuit à minuit UTC.
      const sales = await client.query<{ n: string; net: string }>(
        `SELECT (SELECT count(*) FROM sales WHERE created_at >= $1::date AND created_at < $1::date + 1
                   AND ($2::uuid IS NULL OR created_by = $2)) AS n,
                (SELECT coalesce(sum(total_xof), 0) FROM sales
                 WHERE created_at >= $1::date AND created_at < $1::date + 1
                   AND ($2::uuid IS NULL OR created_by = $2))
              - (SELECT coalesce(sum(total_xof), 0) FROM sale_reversals
                 WHERE created_at >= $1::date AND created_at < $1::date + 1
                   AND ($2::uuid IS NULL OR created_by = $2)) AS net`,
        [day, who],
      );
      const tenant = await client.query<{ name: string }>(
        'SELECT name FROM tenants WHERE id = $1',
        [auth.tenantId],
      );
      const byMethod = Object.fromEntries(PAYMENT_METHODS.map((m) => [m, 0])) as Record<
        PaymentMethod,
        number
      >;
      const valid = rows.filter((r) => !r.cancelled_at);
      for (const r of valid) byMethod[r.payment_method] += Number(r.amount_xof);
      return {
        pharmacyName: tenant.rows[0]!.name,
        day,
        ...access,
        entries: rows.map((r) => ({
          id: r.id,
          customerName: r.customer_name,
          customerPhone: r.customer_phone,
          items: r.items,
          amountXof: Number(r.amount_xof),
          paymentMethod: r.payment_method,
          saleNo: r.sale_no === null ? null : Number(r.sale_no),
          ticketCheck:
            r.sale_no === null
              ? null
              : r.sale_total === null
                ? 'missing'
                : r.sale_total === r.amount_xof
                  ? 'match'
                  : 'different',
          createdById: r.created_by,
          createdByName: r.created_by_name,
          createdAt: r.created_at.toISOString(),
          cancelledAt: r.cancelled_at?.toISOString() ?? null,
          cancelledByName: r.cancelled_by_name,
          cancelReason: r.cancel_reason,
        })),
        totals: {
          count: valid.length,
          totalXof: valid.reduce((n, r) => n + Number(r.amount_xof), 0),
          byMethod,
        },
        sales: { count: Number(sales.rows[0]!.n), netXof: Number(sales.rows[0]!.net) },
      };
    });
  }

  /** Totaux des derniers jours remplis, du plus récent au plus ancien. */
  async days(auth: AuthContext): Promise<SalesRegisterDayTotal[]> {
    const { everyone } = await this.access(auth);
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<{ day: string; n: string; total: string }>(
        `SELECT to_char(entry_day, 'YYYY-MM-DD') AS day, count(*) AS n, sum(amount_xof) AS total
         FROM sales_register_entries
         WHERE cancelled_at IS NULL AND ($1::uuid IS NULL OR created_by = $1)
         GROUP BY entry_day ORDER BY entry_day DESC LIMIT 31`,
        [everyone ? null : auth.userId],
      );
      return rows.map((r) => ({ day: r.day, count: Number(r.n), totalXof: Number(r.total) }));
    });
  }

  async create(auth: AuthContext, input: SalesRegisterInput): Promise<{ id: string }> {
    if (input.day > dakarToday()) {
      throw new ValidationError('Une vente ne s’inscrit pas à une date future');
    }
    return this.db.withTenant(auth.tenantId, async (client) => {
      const already = await client.query<{ created_by: string }>(
        'SELECT created_by FROM sales_register_entries WHERE id = $1',
        [input.clientEntryId],
      );
      if (already.rowCount) {
        if (already.rows[0]!.created_by !== auth.userId) {
          throw new ConflictError('Identifiant de ligne déjà utilisé');
        }
        return { id: input.clientEntryId };
      }
      // Ni client ni produits dans le journal, qui est définitif : seulement de quoi contrôler.
      await this.journal.appendWith(client, auth.tenantId, {
        ...governanceOp(auth, 'sales_register.entry', {
          day: input.day,
          registerAmountXof: input.amountXof,
          paymentMethod: input.paymentMethod,
          saleNo: input.saleNo,
        }),
        id: input.clientEntryId,
      });
      await client.query(
        `INSERT INTO sales_register_entries (id, tenant_id, entry_day, customer_name,
           customer_phone, items, amount_xof, payment_method, sale_no, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          input.clientEntryId,
          auth.tenantId,
          input.day,
          input.customerName,
          input.customerPhone,
          input.items,
          input.amountXof,
          input.paymentMethod,
          input.saleNo,
          auth.userId,
          now(),
        ],
      );
      return { id: input.clientEntryId };
    });
  }

  /** Annuler une ligne : son auteur, ou qui contrôle les caisses. */
  async cancel(auth: AuthContext, id: string, reason: string): Promise<{ id: string }> {
    const { canCancelAll } = await this.access(auth);
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<{ created_by: string; cancelled_at: Date | null }>(
        'SELECT created_by, cancelled_at FROM sales_register_entries WHERE id = $1 FOR UPDATE',
        [id],
      );
      const entry = rows[0];
      if (!entry) throw new NotFoundError('Ligne du registre introuvable');
      if (!canCancelAll && entry.created_by !== auth.userId) {
        throw new ForbiddenError('Seul son auteur ou un responsable peut annuler cette ligne');
      }
      if (entry.cancelled_at) throw new ConflictError('Cette ligne est déjà annulée');
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'sales_register.cancel', { entryId: id }, reason),
      );
      await client.query(
        `UPDATE sales_register_entries
         SET cancelled_at = $2, cancelled_by = $3, cancel_reason = $4 WHERE id = $1`,
        [id, now(), auth.userId, reason],
      );
      return { id };
    });
  }
}
