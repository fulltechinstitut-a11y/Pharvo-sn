import { Injectable } from '@nestjs/common';
import {
  cashDayBounds,
  cashDayOf,
  INVESTIGATION_LIMIT,
  INVESTIGATION_PRESET_TYPES,
  investigationDays,
  operationLabel,
  searchKind,
  shiftDay,
  shiftPeriods,
  type CompareBy,
  type CompareResult,
  type CompareRow,
  type InvestigationOptions,
  type InvestigationQuery,
  type InvestigationResult,
  type InvestigationRow,
} from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { now } from '../access/permissions.service';
import { CashService } from '../cash/cash.service';
import { ValidationError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import type { AuthContext } from '../identity/auth.types';
import { BY, scopeAuthors, type DashboardScope } from './scope';

interface Range {
  firstDay: string;
  lastDay: string;
  from: Date;
  to: Date;
}

/** Vente à laquelle se rapporte une opération (vente, annulation, correction de paiement). */
const SALE_REF = 'coalesce(s.id, rv.sale_id, spc.sale_id)';

const MEMBER_AT = (group: string, user: string, at: string) =>
  `EXISTS (SELECT 1 FROM group_memberships gm WHERE gm.group_id = ${group}
     AND gm.user_id = ${user} AND gm.starts_at <= ${at}
     AND (gm.ends_at IS NULL OR gm.ends_at > ${at}))`;

/** Heure de Dakar dans une plage, y compris une plage qui passe minuit (22:00 → 06:00). */
const TIME_IN = (col: string, from: string, to: string) =>
  `(CASE WHEN ${from}::time <= ${to}::time
         THEN (${col} AT TIME ZONE 'Africa/Dakar')::time BETWEEN ${from}::time AND ${to}::time
         ELSE (${col} AT TIME ZONE 'Africa/Dakar')::time >= ${from}::time
           OR (${col} AT TIME ZONE 'Africa/Dakar')::time <= ${to}::time END)`;

/**
 * Investigation (S11, 2e lot ; ADR-0026) : recherche dans le journal des opérations, avec
 * filtres et raccourcis vers l'historique des opérations sensibles, et vue comparative par
 * équipe, shift, personne ou poste. Même droit et même portée que le tableau de bord.
 */
@Injectable()
export class InvestigationService {
  constructor(
    private readonly db: DatabaseService,
    private readonly cash: CashService,
  ) {}

  private async range(
    client: PoolClient,
    q: Pick<InvestigationQuery, 'firstDay' | 'lastDay'>,
  ): Promise<Range> {
    const shifts = await this.cash.shiftsWith(client);
    const days = investigationDays(q, cashDayOf(now(), shifts));
    if ('error' in days) throw new ValidationError(days.error);
    return {
      ...days,
      from: cashDayBounds(days.firstDay, shifts).from,
      to: cashDayBounds(days.lastDay, shifts).to,
    };
  }

  async search(
    auth: AuthContext,
    scope: DashboardScope,
    q: InvestigationQuery,
    limit: number = INVESTIGATION_LIMIT,
  ): Promise<InvestigationResult> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const r = await this.range(client, q);
      const who = await scopeAuthors(client, auth, scope);
      const sync = q.sync ?? 'all';
      let rows: InvestigationRow[] = [];
      let truncated = false;
      if (sync !== 'pending') {
        const ops = await this.operations(client, r, who, q, limit);
        rows = ops.rows;
        truncated = ops.truncated;
      }
      const issuesApply =
        (sync === 'all' || sync === 'pending') && !q.preset && !q.productId && !q.method;
      if (issuesApply) {
        const issues = await this.pendingIssues(client, r, who, q, limit);
        rows = [...rows, ...issues].sort((a, b) => b.at.localeCompare(a.at));
        if (rows.length > limit) {
          rows = rows.slice(0, limit);
          truncated = true;
        }
      }
      return {
        firstDay: r.firstDay,
        lastDay: r.lastDay,
        rows,
        truncated,
        generatedAt: now().toISOString(),
      };
    });
  }

  private async operations(
    client: PoolClient,
    r: Range,
    who: string[] | null,
    q: InvestigationQuery,
    limit: number,
  ): Promise<{ rows: InvestigationRow[]; truncated: boolean }> {
    const params: unknown[] = [r.from, r.to, who, limit + 1];
    const p = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    const where: string[] = [
      'o.server_ts >= $1',
      'o.server_ts < $2',
      BY('o.author_id', 3),
      // Les refus tracés (`*_refused`) restent au journal d'audit, pas dans l'investigation.
      `o.type NOT LIKE '%refused'`,
    ];
    if (q.fromTime && q.toTime) where.push(TIME_IN('o.server_ts', p(q.fromTime), p(q.toTime)));
    else if (q.fromTime) where.push(TIME_IN('o.server_ts', p(q.fromTime), `'23:59:59'`));
    else if (q.toTime) where.push(TIME_IN('o.server_ts', `'00:00'`, p(q.toTime)));
    if (q.deviceId) where.push(`o.device_id = ${p(q.deviceId)}`);
    if (q.userId) where.push(`o.author_id = ${p(q.userId)}`);
    if (q.groupId) where.push(MEMBER_AT(p(q.groupId), 'o.author_id', 'o.server_ts'));
    if (q.productId) {
      const pid = p(q.productId);
      where.push(`(EXISTS (SELECT 1 FROM stock_movements sm WHERE sm.operation_id = o.id
                             AND sm.product_id = ${pid})
                OR pc.product_id = ${pid}
                OR o.payload->>'productId' = ${pid}::text
                OR EXISTS (SELECT 1 FROM sensitive_requests sr WHERE sr.id = o.id
                             AND sr.payload->>'productId' = ${pid}::text))`);
    }
    if (q.method === 'credit') {
      where.push(`EXISTS (SELECT 1 FROM customer_credit_entries ce
                          WHERE ce.sale_id = ${SALE_REF} AND ce.kind = 'sale')`);
    } else if (q.method) {
      where.push(`EXISTS (SELECT 1 FROM sale_payments_effective pe
                          WHERE pe.sale_id = ${SALE_REF} AND pe.method = ${p(q.method)})`);
    }
    if (q.sync === 'online') where.push('ss.offline_at IS NULL');
    if (q.sync === 'offline') where.push('ss.offline_at IS NOT NULL');
    if (q.preset) {
      where.push(`o.type = ANY(${p(INVESTIGATION_PRESET_TYPES[q.preset])}::text[])`);
      if (q.preset === 'discount') {
        where.push('EXISTS (SELECT 1 FROM sale_discounts d2 WHERE d2.sale_id = o.id)');
      }
    }
    if (q.q) {
      const kind = searchKind(q.q);
      if (kind === 'id') {
        const id = p(q.q.toLowerCase());
        where.push(`(o.id = ${id}::uuid OR o.linked_operation_id = ${id}::uuid
                     OR ${SALE_REF} = ${id}::uuid)`);
      } else if (kind === 'number') {
        const n = p(Number(q.q.replace(/[\s.]/g, '')));
        where.push(`(ss.sale_no = ${n} OR ss.total_xof = ${n}
                     OR abs(coalesce(o.amount_xof, 0)) = ${n})`);
      } else {
        const like = p(`%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
        where.push(`(u.full_name ILIKE ${like} OR o.reason ILIKE ${like}
                     OR EXISTS (SELECT 1 FROM stock_movements sm JOIN products pr ON pr.id = sm.product_id
                                WHERE sm.operation_id = o.id AND pr.name ILIKE ${like})
                     OR EXISTS (SELECT 1 FROM products pr WHERE pr.id = pc.product_id
                                AND pr.name ILIKE ${like}))`);
      }
    }

    const { rows } = await client.query<{
      id: string;
      at: Date;
      type: string;
      amount: string | null;
      reason: string | null;
      author: string;
      device: string | null;
      validator: string | null;
      sale_no: string | null;
      offline: boolean;
      discounted: boolean;
      products: string | null;
      price: string | null;
      correction: string | null;
    }>(
      `SELECT o.id, o.server_ts AS at, o.type,
              coalesce(o.amount_xof, -rv.total_xof, s.total_xof, cm.amount_xof, spc.amount_xof)
                AS amount,
              coalesce(o.reason, sd.reason, cm.reason, spc.reason, pc.reason) AS reason,
              u.full_name AS author, dv.name AS device, v.full_name AS validator,
              ss.sale_no, (ss.offline_at IS NOT NULL) AS offline,
              (sd.sale_id IS NOT NULL) AS discounted,
              (SELECT string_agg(DISTINCT pr.name, ', ') FROM stock_movements sm
               JOIN products pr ON pr.id = sm.product_id WHERE sm.operation_id = o.id) AS products,
              CASE WHEN pc.id IS NOT NULL THEN
                (SELECT name FROM products WHERE id = pc.product_id) || ' : ' || pc.old_price_xof
                  || ' → ' || pc.new_price_xof || ' F' END AS price,
              CASE WHEN spc.id IS NOT NULL THEN spc.from_method || ' → ' || spc.to_method END
                AS correction
       FROM operations o
       JOIN users u ON u.id = o.author_id
       LEFT JOIN devices dv ON dv.id = o.device_id
       LEFT JOIN sales s ON s.id = o.id
       LEFT JOIN sale_reversals rv ON rv.id = o.id
       LEFT JOIN sale_payment_corrections spc ON spc.id = o.id
       LEFT JOIN sales ss ON ss.id = ${SALE_REF}
       LEFT JOIN sale_discounts sd ON sd.sale_id = s.id
       LEFT JOIN cash_movements cm ON cm.id = o.id
       LEFT JOIN product_price_changes pc ON pc.id = o.id
       LEFT JOIN sensitive_decisions dec ON dec.request_id = o.id
       LEFT JOIN users v ON v.id = coalesce(rv.validated_by, sd.approved_by, cm.approved_by,
                                            spc.approved_by, pc.validated_by, dec.decided_by)
       WHERE ${where.join(' AND ')}
       ORDER BY o.server_ts DESC LIMIT $4`,
      params,
    );
    const truncated = rows.length > limit;
    return {
      truncated,
      rows: rows.slice(0, limit).map((x) => ({
        ref: { kind: 'operation', id: x.id },
        at: x.at.toISOString(),
        type: x.type,
        label: `${operationLabel(x.type)}${x.discounted ? ' (remisée)' : ''}`,
        detail:
          [x.sale_no ? `Ticket n° ${x.sale_no}` : null, x.price, x.correction, x.products]
            .filter(Boolean)
            .join(' · ') || null,
        amountXof: x.amount === null ? null : Number(x.amount),
        authorName: x.author,
        deviceName: x.device,
        validatorName: x.validator,
        reason: x.reason,
        sync: x.offline ? 'offline' : 'online',
      })),
    };
  }

  /** Ventes hors-ligne encore sans décision : elles ne sont pas (encore) au journal. */
  private async pendingIssues(
    client: PoolClient,
    r: Range,
    who: string[] | null,
    q: InvestigationQuery,
    limit: number,
  ): Promise<InvestigationRow[]> {
    const params: unknown[] = [r.from, r.to, who, limit];
    const p = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    const where = [
      'i.client_created_at >= $1',
      'i.client_created_at < $2',
      BY('i.user_id', 3),
      'NOT EXISTS (SELECT 1 FROM offline_sale_decisions d WHERE d.issue_id = i.id)',
    ];
    if (q.fromTime && q.toTime) {
      where.push(TIME_IN('i.client_created_at', p(q.fromTime), p(q.toTime)));
    }
    if (q.deviceId) where.push(`i.device_id = ${p(q.deviceId)}`);
    if (q.userId) where.push(`i.user_id = ${p(q.userId)}`);
    if (q.groupId) where.push(MEMBER_AT(p(q.groupId), 'i.user_id', 'i.client_created_at'));
    const amount = `(SELECT coalesce(sum((x->>'amountXof')::bigint), 0)
                     FROM jsonb_array_elements(coalesce(i.payload->'payments', '[]'::jsonb)) x)`;
    if (q.q) {
      const kind = searchKind(q.q);
      if (kind === 'id') where.push(`i.id = ${p(q.q.toLowerCase())}::uuid`);
      else if (kind === 'number') where.push(`${amount} = ${p(Number(q.q.replace(/[\s.]/g, '')))}`);
      else {
        const like = p(`%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
        where.push(`(u.full_name ILIKE ${like} OR i.message ILIKE ${like})`);
      }
    }
    const { rows } = await client.query<{
      id: string;
      at: Date;
      message: string | null;
      amount: string;
      author: string;
      device: string | null;
    }>(
      `SELECT i.id, i.client_created_at AS at, i.message, ${amount} AS amount,
              u.full_name AS author, dv.name AS device
       FROM offline_sale_issues i JOIN users u ON u.id = i.user_id
       LEFT JOIN devices dv ON dv.id = i.device_id
       WHERE ${where.join(' AND ')}
       ORDER BY i.client_created_at DESC LIMIT $4`,
      params,
    );
    return rows.map((x) => ({
      ref: { kind: 'offline', id: x.id },
      at: x.at.toISOString(),
      type: 'offline_sale.pending',
      label: 'Vente hors-ligne à résoudre',
      detail: x.message,
      amountXof: Number(x.amount),
      authorName: x.author,
      deviceName: x.device,
      validatorName: null,
      reason: null,
      sync: 'pending',
    }));
  }

  /**
   * Vue comparative : ventes, annulations, remises et écarts par équipe (appartenance de
   * l'auteur au moment de l'opération), shift, personne ou poste. Un écart contesté (passation avec réserve)
   * n'est jamais imputé : il est compté à part, « non attribué ».
   */
  async compare(
    auth: AuthContext,
    scope: DashboardScope,
    by: CompareBy,
    q: Pick<InvestigationQuery, 'firstDay' | 'lastDay'>,
  ): Promise<CompareResult> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const r = await this.range(client, q);
      const who = await scopeAuthors(client, auth, scope);
      const range = [r.from, r.to, who];
      type Fact = { user_id: string; device_id: string | null; at: Date; amount: string };
      const facts = async (sql: string) => (await client.query<Fact>(sql, range)).rows;
      const sales = await facts(
        `SELECT created_by AS user_id, device_id, created_at AS at, total_xof AS amount FROM sales
         WHERE created_at >= $1 AND created_at < $2 AND ${BY('created_by', 3)}`,
      );
      const reversals = await facts(
        `SELECT rv.created_by AS user_id, rq.device_id, rv.created_at AS at, rv.total_xof AS amount
         FROM sale_reversals rv LEFT JOIN sensitive_requests rq ON rq.id = rv.request_id
         WHERE rv.created_at >= $1 AND rv.created_at < $2 AND ${BY('rv.created_by', 3)}`,
      );
      const discounts = await facts(
        `SELECT s.created_by AS user_id, s.device_id, s.created_at AS at, sd.amount_xof AS amount
         FROM sale_discounts sd JOIN sales s ON s.id = sd.sale_id
         WHERE s.created_at >= $1 AND s.created_at < $2 AND ${BY('s.created_by', 3)}`,
      );
      const gaps = (
        await client.query<Fact & { reserved: boolean }>(
          `SELECT an.responsible_user_id AS user_id, cs.device_id, an.created_at AS at,
                  an.gap_xof AS amount, an.reserved
           FROM cash_anomalies an JOIN cash_sessions cs ON cs.id = an.cash_session_id
           WHERE an.created_at >= $1 AND an.created_at < $2 AND ${BY('an.responsible_user_id', 3)}`,
          range,
        )
      ).rows;

      const buckets = await this.buckets(client, by, r, who);
      const rows = new Map<string | null, CompareRow>();
      const row = (key: string | null, name: string) => {
        let x = rows.get(key);
        if (!x) {
          x = {
            key,
            name,
            salesCount: 0,
            salesXof: 0,
            reversalsCount: 0,
            reversalsXof: 0,
            discountsCount: 0,
            discountsXof: 0,
            gapsCount: 0,
            shortXof: 0,
            overXof: 0,
          };
          rows.set(key, x);
        }
        return x;
      };
      for (const b of buckets.names) row(b.key, b.name);
      const each = (f: Fact, add: (x: CompareRow, amount: number) => void) => {
        const keys = buckets.of(f);
        for (const k of keys.length ? keys : [null]) {
          add(row(k, k === null ? buckets.outside : buckets.name(k)), Number(f.amount));
        }
      };
      for (const f of sales) each(f, (x, a) => ((x.salesCount += 1), (x.salesXof += a)));
      for (const f of reversals)
        each(f, (x, a) => ((x.reversalsCount += 1), (x.reversalsXof += a)));
      for (const f of discounts)
        each(f, (x, a) => ((x.discountsCount += 1), (x.discountsXof += a)));
      const unattributed = { count: 0, gapXof: 0 };
      for (const g of gaps) {
        if (g.reserved) {
          unattributed.count += 1;
          unattributed.gapXof += Number(g.amount);
          continue;
        }
        each(g, (x, a) => {
          x.gapsCount += 1;
          if (a < 0) x.shortXof += -a;
          else x.overXof += a;
        });
      }
      return {
        by,
        firstDay: r.firstDay,
        lastDay: r.lastDay,
        rows:
          by === 'user' || by === 'device'
            ? [...rows.values()].sort((x, y) => y.salesXof - x.salesXof)
            : [...rows.values()],
        unattributedGaps: unattributed,
        generatedAt: now().toISOString(),
      };
    });
  }

  /**
   * Comment ranger une opération : par équipe de l'auteur à cet instant, par shift, par auteur ou
   * par poste. Les comptes désactivés et les postes retirés n'apparaissent que s'ils ont une
   * opération dans la période.
   */
  private async buckets(client: PoolClient, by: CompareBy, r: Range, who: string[] | null) {
    if (by === 'user' || by === 'device') {
      const { rows } = await client.query<{ id: string; name: string; active: boolean }>(
        by === 'user'
          ? `SELECT id, full_name AS name, status = 'active' AS active FROM users
             WHERE ${BY('id', 1)} ORDER BY full_name`
          : `SELECT id, name, status = 'active' AND kind = 'pos' AND $1::uuid[] IS NULL AS active
             FROM devices ORDER BY name`,
        [who],
      );
      const names = new Map(rows.map((x) => [x.id, x.name]));
      return {
        names: rows
          .filter((x) => x.active)
          .map((x) => ({ key: x.id as string | null, name: x.name })),
        outside: by === 'user' ? 'Sans auteur' : 'Sans poste',
        name: (k: string) => names.get(k) ?? '—',
        of: (f: { user_id: string; device_id: string | null }) => {
          const k = by === 'user' ? f.user_id : f.device_id;
          return k ? [k] : [];
        },
      };
    }
    if (by === 'group') {
      const groups = (
        await client.query<{ id: string; name: string }>(
          `SELECT id, name FROM groups ORDER BY status, name`,
        )
      ).rows;
      const members = (
        await client.query<{
          group_id: string;
          user_id: string;
          starts_at: Date;
          ends_at: Date | null;
        }>('SELECT group_id, user_id, starts_at, ends_at FROM group_memberships')
      ).rows;
      const names = new Map(groups.map((g) => [g.id, g.name]));
      return {
        names: groups.map((g) => ({ key: g.id as string | null, name: g.name })),
        outside: 'Sans équipe',
        name: (k: string) => names.get(k) ?? '—',
        of: ({ user_id: user, at }: { user_id: string; at: Date }) => [
          ...new Set(
            members
              .filter(
                (m) =>
                  m.user_id === user && m.starts_at <= at && (m.ends_at === null || m.ends_at > at),
              )
              .map((m) => m.group_id),
          ),
        ],
      };
    }
    const shifts = await this.cash.shiftsWith(client);
    const periods: { name: string; from: Date; to: Date }[] = [];
    for (let d = r.firstDay; d <= r.lastDay; d = shiftDay(d, 1)) {
      if (shifts.length) periods.push(...shiftPeriods(d, shifts));
      else periods.push({ name: 'Journée', ...cashDayBounds(d, shifts) });
    }
    const names = shifts.length ? shifts.map((s) => s.name) : ['Journée'];
    return {
      names: names.map((n) => ({ key: n as string | null, name: n })),
      outside: 'Hors shift',
      name: (k: string) => k,
      of: ({ at }: { at: Date }) =>
        periods.filter((x) => at >= x.from && at < x.to).map((x) => x.name),
    };
  }

  /** Choix proposés dans les filtres, limités à la portée de la personne. */
  async options(auth: AuthContext, scope: DashboardScope): Promise<InvestigationOptions> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const who = await scopeAuthors(client, auth, scope);
      const list = async (sql: string, params: unknown[] = []) =>
        (await client.query<{ id: string; name: string }>(sql, params)).rows;
      return {
        users: await list(
          `SELECT id, full_name AS name FROM users WHERE ${BY('id', 1)} ORDER BY full_name`,
          [who],
        ),
        devices: await list('SELECT id, name FROM devices ORDER BY name'),
        groups: await list(`SELECT id, name FROM groups WHERE status = 'active' ORDER BY name`),
        products: await list(
          `SELECT id, name FROM products WHERE status = 'active' ORDER BY name LIMIT 5000`,
        ),
      };
    });
  }
}
