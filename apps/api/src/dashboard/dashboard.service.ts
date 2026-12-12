import { Injectable } from '@nestjs/common';
import {
  cashDayOf,
  dakarToday,
  dashboardPeriod,
  DEFAULT_EXPIRY_WARNING_DAYS,
  moneyCaveats,
  operationLabel,
  PAYMENT_METHOD_LABELS,
  shiftPeriods,
  type DashboardPeriodKind,
  type DashboardView,
  type DrillRow,
  type IndicatorKey,
  type PaymentMethod,
} from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { now } from '../access/permissions.service';
import { CashService } from '../cash/cash.service';
import { NotFoundError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import type { AuthContext } from '../identity/auth.types';
import { SalesService, type SaleView } from '../sales/sales.service';

export type DashboardScope = 'all' | 'team' | 'own';

interface Period {
  kind: DashboardPeriodKind;
  day: string;
  firstDay: string;
  lastDay: string;
  from: Date;
  to: Date;
}

/** Lignes de détail : au plus autant, les plus récentes d'abord. */
const ITEMS_LIMIT = 500;

/** Filtre « auteurs » : `NULL` = toute l'officine. */
const BY = (col: string, n: number) => `($${n}::uuid[] IS NULL OR ${col} = ANY($${n}::uuid[]))`;

const OPEN_ANOMALY = `NOT EXISTS (SELECT 1 FROM cash_anomaly_events e
  WHERE e.anomaly_id = a.id AND e.kind = 'resolution')`;
const PENDING_REQUEST = `NOT EXISTS (SELECT 1 FROM sensitive_decisions d WHERE d.request_id = r.id)
  AND NOT EXISTS (SELECT 1 FROM sale_reversals v WHERE v.request_id = r.id)`;
const PENDING_OFFLINE = `NOT EXISTS (SELECT 1 FROM offline_sale_decisions d WHERE d.issue_id = i.id)`;

const nextDay = (d: string) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

export interface OperationDetail {
  id: string;
  type: string;
  label: string;
  authorName: string;
  deviceName: string;
  drawerName: string | null;
  localTs: string;
  serverTs: string;
  amountXof: number | null;
  reason: string | null;
  payload: Record<string, unknown>;
  /** Opération d'origine (pour une contre-opération). */
  linked: { id: string; label: string; at: string } | null;
  /** Ce qui s'est passé ensuite sur cette opération : corrections, annulations, décisions… */
  history: { id: string; label: string; at: string; authorName: string; reason: string | null }[];
  sale: SaleView | null;
}

interface ItemRow {
  id: string;
  at: Date | null;
  label: string;
  detail: string | null;
  amount: string | null;
  author: string | null;
  device: string | null;
  pending?: boolean;
}

/**
 * Tableau de bord gérant et détail en trois clics (S11, 1er lot ; ADR-0025). Chaque chiffre se
 * recalcule depuis les tables de l'officine ; un chiffre qui dépend d'opérations non confirmées
 * est accompagné de ses raisons. Portée « équipe » : les opérations des membres des équipes dont
 * la personne est responsable, et les siennes.
 */
@Injectable()
export class DashboardService {
  constructor(
    private readonly db: DatabaseService,
    private readonly cash: CashService,
    private readonly sales: SalesService,
  ) {}

  private async period(
    client: PoolClient,
    kind: DashboardPeriodKind,
    day: string | null,
  ): Promise<Period> {
    const shifts = await this.cash.shiftsWith(client);
    const d = day ?? cashDayOf(now(), shifts);
    return { kind, day: d, ...dashboardPeriod(kind, d, shifts) };
  }

  /** Personnes dont on voit les opérations ; `null` : toute l'officine. */
  private async authors(
    client: PoolClient,
    auth: AuthContext,
    scope: DashboardScope,
  ): Promise<string[] | null> {
    if (scope === 'all') return null;
    if (scope === 'own') return [auth.userId];
    const { rows } = await client.query<{ user_id: string }>(
      `SELECT DISTINCT m.user_id FROM group_memberships m
       WHERE m.starts_at <= $2 AND (m.ends_at IS NULL OR m.ends_at > $2)
         AND m.group_id IN (SELECT x.group_id FROM group_memberships x
                            WHERE x.user_id = $1 AND x.is_lead AND x.starts_at <= $2
                              AND (x.ends_at IS NULL OR x.ends_at > $2))`,
      [auth.userId, now()],
    );
    return [...new Set([auth.userId, ...rows.map((r) => r.user_id)])];
  }

  async view(
    auth: AuthContext,
    scope: DashboardScope,
    kind: DashboardPeriodKind,
    day: string | null,
  ): Promise<DashboardView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const p = await this.period(client, kind, day);
      const who = await this.authors(client, auth, scope);
      const at = now();
      const range = [p.from, p.to, who];
      const one = async (sql: string, params: unknown[] = range) =>
        (await client.query<Record<string, string>>(sql, params)).rows[0]!;

      const sales = await one(
        `SELECT count(*) AS n, coalesce(sum(total_xof), 0) AS total FROM sales
         WHERE created_at >= $1 AND created_at < $2 AND ${BY('created_by', 3)}`,
      );
      const disc = await one(
        `SELECT count(*) AS n, coalesce(sum(sd.amount_xof), 0) AS total
         FROM sale_discounts sd JOIN sales s ON s.id = sd.sale_id
         WHERE s.created_at >= $1 AND s.created_at < $2 AND ${BY('s.created_by', 3)}`,
      );
      const rv = (
        await client.query<{ kind: 'cancel' | 'return'; n: string; total: string }>(
          `SELECT kind, count(*) AS n, sum(total_xof) AS total FROM sale_reversals
           WHERE created_at >= $1 AND created_at < $2 AND ${BY('created_by', 3)} GROUP BY kind`,
          range,
        )
      ).rows;
      const rev = (k: 'cancel' | 'return') => {
        const r = rv.find((x) => x.kind === k);
        return { count: Number(r?.n ?? 0), totalXof: Number(r?.total ?? 0) };
      };

      const byMethod: Record<PaymentMethod, number> = {
        cash: 0,
        wave: 0,
        orange_money: 0,
        card: 0,
        credit: 0,
      };
      for (const r of (
        await client.query<{ method: PaymentMethod; amount: string }>(
          `SELECT p.method, sum(p.amount_xof) AS amount
           FROM sale_payments_effective p JOIN sales s ON s.id = p.sale_id
           WHERE s.created_at >= $1 AND s.created_at < $2 AND ${BY('s.created_by', 3)}
           GROUP BY p.method`,
          range,
        )
      ).rows) {
        byMethod[r.method] = Number(r.amount);
      }
      const credit = await one(
        `SELECT coalesce(sum(e.amount_xof), 0) AS total FROM customer_credit_entries e
         JOIN sales s ON s.id = e.sale_id
         WHERE e.kind = 'sale' AND s.created_at >= $1 AND s.created_at < $2
           AND ${BY('s.created_by', 3)}`,
      );
      byMethod.credit = Number(credit.total);
      const repaid = await one(
        `SELECT coalesce(sum(amount_xof), 0) AS total FROM customer_credit_entries
         WHERE kind = 'repayment' AND created_at >= $1 AND created_at < $2
           AND ${BY('created_by', 3)}`,
      );

      const sessionIds = (
        await client.query<{ id: string }>(
          `SELECT id FROM cash_sessions
           WHERE opened_at < $2 AND (closed_at IS NULL OR closed_at >= $1) AND ${BY('user_id', 3)}
           ORDER BY opened_at`,
          range,
        )
      ).rows.map((r) => r.id);
      const sessions = await this.cash.load(client, sessionIds);

      const gaps = await one(
        `SELECT count(*) AS n,
                coalesce(sum(-gap_xof) FILTER (WHERE gap_xof < 0), 0) AS short,
                coalesce(sum(gap_xof) FILTER (WHERE gap_xof > 0), 0) AS over
         FROM cash_anomalies WHERE created_at >= $1 AND created_at < $2
           AND ${BY('responsible_user_id', 3)}`,
      );
      const ops = (
        await client.query<{ type: string; n: string }>(
          `SELECT type, count(*) AS n FROM operations
           WHERE type IN ('cash.movement', 'sale.payment_corrected')
             AND server_ts >= $1 AND server_ts < $2 AND ${BY('author_id', 3)}
           GROUP BY type`,
          range,
        )
      ).rows;
      const opCount = (t: string) => Number(ops.find((o) => o.type === t)?.n ?? 0);

      const today = dakarToday(at);
      const stock = await one(
        `SELECT count(*) FILTER (WHERE coalesce(s.usable, 0) <= 0) AS zero,
                count(*) FILTER (WHERE coalesce(s.usable, 0) > 0
                                   AND coalesce(s.usable, 0) <= p.min_stock) AS low
         FROM products p
         LEFT JOIN (SELECT product_id, sum(quantity) FILTER (WHERE expires_on >= $1::date) AS usable
                    FROM lot_balances GROUP BY product_id) s ON s.product_id = p.id
         WHERE p.status = 'active'`,
        [today],
      );
      const lots = await one(
        `SELECT count(*) FILTER (WHERE expires_on < $1::date) AS expired,
                count(*) FILTER (WHERE expires_on >= $1::date) AS soon
         FROM lot_balances WHERE quantity > 0 AND expires_on <= $1::date + $2::int`,
        [today, DEFAULT_EXPIRY_WARNING_DAYS],
      );

      const anomalies = await one(
        `SELECT count(*) AS n, coalesce(sum(a.gap_xof), 0) AS gap FROM cash_anomalies a
         WHERE ${OPEN_ANOMALY} AND ${BY('a.responsible_user_id', 1)}`,
        [who],
      );
      const offline = await one(
        `SELECT count(*) AS n,
                count(*) FILTER (WHERE i.client_created_at >= $2
                                   AND i.client_created_at < $3) AS inside
         FROM offline_sale_issues i WHERE ${PENDING_OFFLINE} AND ${BY('i.user_id', 1)}`,
        [who, p.from, p.to],
      );
      const requests = await one(
        `SELECT count(*) AS n,
                count(*) FILTER (WHERE r.type = 'sale_reversal'
                                   AND r.created_at >= $2 AND r.created_at < $3) AS reversals
         FROM sensitive_requests r WHERE ${PENDING_REQUEST} AND ${BY('r.requested_by', 1)}`,
        [who, p.from, p.to],
      );

      const activity = await this.activity(client, p, who);

      const ongoing = at < p.to;
      const offlineInside = Number(offline.inside);
      const money = moneyCaveats({
        ongoing,
        offlinePending: offlineInside,
        reversalRequests: Number(requests.reversals),
      });
      const salesOnly = moneyCaveats({
        ongoing,
        offlinePending: offlineInside,
        reversalRequests: 0,
      });
      const open = sessions.filter((s) => s.status === 'open');
      const openAnomalies = Number(anomalies.n);
      const notDefinitive: DashboardView['notDefinitive'] = {};
      if (money.length) {
        notDefinitive.net_revenue = money;
        notDefinitive.operations = money;
      }
      if (salesOnly.length) {
        notDefinitive.payments = salesOnly;
        notDefinitive.activity = salesOnly;
      }
      if (open.length) {
        notDefinitive.cash_balance = [
          `${open.length} caisse(s) encore ouverte(s) : solde provisoire`,
        ];
      }
      if (openAnomalies > 0 || ongoing) {
        notDefinitive.cash_gaps = [
          ...(ongoing ? ['Période en cours'] : []),
          ...(openAnomalies ? [`${openAnomalies} écart(s) non résolu(s)`] : []),
        ];
      }

      return {
        period: {
          kind: p.kind,
          day: p.day,
          firstDay: p.firstDay,
          lastDay: p.lastDay,
          from: p.from.toISOString(),
          to: p.to.toISOString(),
          ongoing,
        },
        generatedAt: at.toISOString(),
        scope,
        netRevenue: {
          salesCount: Number(sales.n),
          salesXof: Number(sales.total),
          discountsXof: Number(disc.total),
          cancelsXof: rev('cancel').totalXof,
          returnsXof: rev('return').totalXof,
          netXof: Number(sales.total) - rev('cancel').totalXof - rev('return').totalXof,
        },
        payments: { byMethod, repaymentsXof: Number(repaid.total) },
        cashBalance: {
          sessions: sessions.map((s) => ({
            id: s.id,
            drawerName: s.drawerName,
            userName: s.userName,
            status: s.status,
            expectedCashXof: s.totals.expectedCashXof,
          })),
          openExpectedXof: open.reduce((t, s) => t + s.totals.expectedCashXof, 0),
        },
        cashGaps: {
          count: Number(gaps.n),
          shortXof: Number(gaps.short),
          overXof: Number(gaps.over),
        },
        operations: {
          sales: { count: Number(sales.n), totalXof: Number(sales.total) },
          cancels: rev('cancel'),
          returns: rev('return'),
          discounts: { count: Number(disc.n), totalXof: Number(disc.total) },
          cashMovements: opCount('cash.movement'),
          paymentCorrections: opCount('sale.payment_corrected'),
        },
        stockouts: { zero: Number(stock.zero), belowMin: Number(stock.low) },
        expiring: {
          soon: Number(lots.soon),
          expired: Number(lots.expired),
          warningDays: DEFAULT_EXPIRY_WARNING_DAYS,
        },
        openIssues: {
          anomalies: { count: openAnomalies, gapXof: Number(anomalies.gap) },
          offlinePending: Number(offline.n),
          validationsPending: Number(requests.n),
        },
        activity,
        notDefinitive,
      };
    });
  }

  /** Ventes par shift (ou par journée sans shifts), cumulées sur la période. */
  private async activity(
    client: PoolClient,
    p: Period,
    who: string[] | null,
  ): Promise<DashboardView['activity']> {
    const shifts = await this.cash.shiftsWith(client);
    const buckets: { name: string; groupId: string | null; from: Date; to: Date }[] = [];
    for (let d = p.firstDay; d <= p.lastDay; d = nextDay(d)) {
      if (shifts.length) buckets.push(...shiftPeriods(d, shifts));
      else buckets.push({ name: 'Journée', groupId: null, ...dashboardPeriod('day', d, []) });
    }
    const groupIds = shifts.map((s) => s.groupId).filter((g): g is string => !!g);
    const groups = new Map(
      (
        await client.query<{ id: string; name: string }>(
          'SELECT id, name FROM groups WHERE id = ANY($1::uuid[])',
          [groupIds],
        )
      ).rows.map((g) => [g.id, g.name]),
    );
    const out = new Map<string, DashboardView['activity'][number]>();
    for (const b of buckets) {
      const { rows } = await client.query<{ name: string; n: string; total: string }>(
        `SELECT u.full_name AS name, count(*) AS n, sum(s.total_xof) AS total
         FROM sales s JOIN users u ON u.id = s.created_by
         WHERE s.created_at >= $1 AND s.created_at < $2 AND ${BY('s.created_by', 3)}
         GROUP BY u.full_name`,
        [b.from, b.to, who],
      );
      const row = out.get(b.name) ?? {
        name: b.name,
        groupName: b.groupId ? (groups.get(b.groupId) ?? null) : null,
        salesCount: 0,
        salesXof: 0,
        authors: [],
      };
      for (const r of rows) {
        row.salesCount += Number(r.n);
        row.salesXof += Number(r.total);
        if (!row.authors.includes(r.name)) row.authors.push(r.name);
      }
      out.set(b.name, row);
    }
    return [...out.values()].map((r) => ({
      ...r,
      authors: [...r.authors].sort((x, y) => x.localeCompare(y, 'fr')),
    }));
  }

  /** Deuxième clic : les opérations (ou fiches) derrière un indicateur. */
  async items(
    auth: AuthContext,
    scope: DashboardScope,
    key: IndicatorKey,
    kind: DashboardPeriodKind,
    day: string | null,
  ): Promise<DrillRow[]> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const p = await this.period(client, kind, day);
      const who = await this.authors(client, auth, scope);
      const range = [p.from, p.to, who, ITEMS_LIMIT];
      const rows = async (sql: string, params: unknown[] = range) =>
        (await client.query<ItemRow>(sql, params)).rows;
      const map = (refKind: DrillRow['ref']['kind'], r: ItemRow): DrillRow => ({
        ref: { kind: refKind, id: r.id },
        at: r.at ? r.at.toISOString() : null,
        label: r.label,
        detail: r.detail,
        amountXof: r.amount === null ? null : Number(r.amount),
        authorName: r.author,
        deviceName: r.device,
        pending: r.pending === true,
      });
      const byTime = (list: DrillRow[]) =>
        list.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '')).slice(0, ITEMS_LIMIT);

      const offlineRows = (all: boolean) =>
        rows(
          `SELECT i.id, i.client_created_at AS at, 'Vente hors-ligne à résoudre' AS label,
                  i.message AS detail,
                  (SELECT coalesce(sum((x->>'amountXof')::bigint), 0)
                   FROM jsonb_array_elements(coalesce(i.payload->'payments', '[]'::jsonb)) x)
                    AS amount,
                  u.full_name AS author, dv.name AS device, true AS pending
           FROM offline_sale_issues i JOIN users u ON u.id = i.user_id
           JOIN devices dv ON dv.id = i.device_id
           WHERE ${PENDING_OFFLINE} AND ${BY('i.user_id', 3)}
             ${all ? '' : 'AND i.client_created_at >= $1 AND i.client_created_at < $2'}
           ORDER BY i.client_created_at DESC LIMIT $4`,
        );

      switch (key) {
        case 'net_revenue': {
          const sales = await rows(
            `SELECT s.id, s.created_at AS at, 'Ticket n° ' || s.sale_no AS label,
                    CASE WHEN s.offline_at IS NOT NULL THEN 'Vente hors-ligne' END AS detail,
                    s.total_xof AS amount, u.full_name AS author, dv.name AS device
             FROM sales s JOIN users u ON u.id = s.created_by JOIN devices dv ON dv.id = s.device_id
             WHERE s.created_at >= $1 AND s.created_at < $2 AND ${BY('s.created_by', 3)}
             ORDER BY s.created_at DESC LIMIT $4`,
          );
          const reversals = await rows(
            `SELECT rv.id, rv.created_at AS at,
                    CASE rv.kind WHEN 'cancel' THEN 'Annulation' ELSE 'Retour' END
                      || ' du ticket n° ' || s.sale_no AS label,
                    o.reason AS detail, -rv.total_xof AS amount, u.full_name AS author,
                    dv.name AS device
             FROM sale_reversals rv JOIN sales s ON s.id = rv.sale_id
             JOIN operations o ON o.id = rv.id JOIN users u ON u.id = rv.created_by
             JOIN devices dv ON dv.id = o.device_id
             WHERE rv.created_at >= $1 AND rv.created_at < $2 AND ${BY('rv.created_by', 3)}
             ORDER BY rv.created_at DESC LIMIT $4`,
          );
          return byTime([
            ...sales.map((r) => map('operation', r)),
            ...reversals.map((r) => map('operation', r)),
            ...(await offlineRows(false)).map((r) => map('offline', r)),
          ]);
        }
        case 'payments': {
          const { rows: list } = await client.query<ItemRow & { method: PaymentMethod }>(
            `SELECT s.id, s.created_at AS at, 'Ticket n° ' || s.sale_no AS label, p.method,
                    p.reference AS detail, p.amount_xof AS amount, u.full_name AS author,
                    dv.name AS device
             FROM sale_payments_effective p JOIN sales s ON s.id = p.sale_id
             JOIN users u ON u.id = s.created_by JOIN devices dv ON dv.id = s.device_id
             WHERE s.created_at >= $1 AND s.created_at < $2 AND ${BY('s.created_by', 3)}
             ORDER BY s.created_at DESC, p.method LIMIT $4`,
            range,
          );
          return list.map((r) =>
            map('operation', { ...r, label: `${r.label} · ${PAYMENT_METHOD_LABELS[r.method]}` }),
          );
        }
        case 'cash_balance':
        case 'activity':
          return (
            await rows(
              `SELECT cs.id, cs.opened_at AS at,
                      d.name || CASE WHEN cs.status = 'open' THEN ' (ouverte)' ELSE '' END AS label,
                      'Ouverte le ' || to_char(cs.opened_at AT TIME ZONE 'Africa/Dakar',
                                               'DD/MM HH24:MI') AS detail,
                      NULL::bigint AS amount, u.full_name AS author, dv.name AS device,
                      (cs.status = 'open') AS pending
               FROM cash_sessions cs JOIN cash_drawers d ON d.id = cs.drawer_id
               JOIN users u ON u.id = cs.user_id JOIN devices dv ON dv.id = cs.device_id
               WHERE cs.opened_at < $2 AND (cs.closed_at IS NULL OR cs.closed_at >= $1)
                 AND ${BY('cs.user_id', 3)}
               ORDER BY cs.opened_at DESC LIMIT $4`,
            )
          ).map((r) => map('session', r));
        case 'cash_gaps':
          return (
            await rows(
              `SELECT a.id, a.created_at AS at,
                      CASE WHEN a.handover_id IS NULL THEN 'Fermeture' ELSE 'Passation' END
                        || ' · ' || d.name AS label,
                      a.initial_note AS detail, a.gap_xof AS amount, u.full_name AS author,
                      dv.name AS device, ${OPEN_ANOMALY} AS pending
               FROM cash_anomalies a JOIN cash_drawers d ON d.id = a.drawer_id
               JOIN users u ON u.id = a.responsible_user_id
               JOIN operations o ON o.id = a.id JOIN devices dv ON dv.id = o.device_id
               WHERE a.created_at >= $1 AND a.created_at < $2
                 AND ${BY('a.responsible_user_id', 3)}
               ORDER BY a.created_at DESC LIMIT $4`,
            )
          ).map((r) => map('operation', r));
        case 'operations':
          return (
            await rows(
              `SELECT o.id, o.server_ts AS at, o.type AS label, o.reason AS detail,
                      o.amount_xof AS amount, u.full_name AS author, dv.name AS device
               FROM operations o JOIN users u ON u.id = o.author_id
               JOIN devices dv ON dv.id = o.device_id
               WHERE o.type IN ('sale.create', 'sale.reversal', 'sale.payment_corrected',
                                'cash.movement', 'customer.repayment', 'offline_sale.record',
                                'offline_sale.reject')
                 AND o.server_ts >= $1 AND o.server_ts < $2 AND ${BY('o.author_id', 3)}
               ORDER BY o.server_ts DESC LIMIT $4`,
            )
          ).map((r) => map('operation', { ...r, label: operationLabel(r.label) }));
        case 'stockouts':
          return (
            await rows(
              `SELECT p.id, NULL::timestamptz AS at, p.name AS label,
                      'Stock vendable ' || coalesce(s.usable, 0) || ' · minimum ' || p.min_stock
                        AS detail,
                      NULL::bigint AS amount, NULL AS author, NULL AS device
               FROM products p
               LEFT JOIN (SELECT product_id,
                                 sum(quantity) FILTER (WHERE expires_on >= $1::date) AS usable
                          FROM lot_balances GROUP BY product_id) s ON s.product_id = p.id
               WHERE p.status = 'active' AND coalesce(s.usable, 0) <= p.min_stock
               ORDER BY coalesce(s.usable, 0), p.name LIMIT $2`,
              [dakarToday(now()), ITEMS_LIMIT],
            )
          ).map((r) => map('product', r));
        case 'expiring':
          return (
            await rows(
              `SELECT b.product_id AS id, NULL::timestamptz AS at,
                      p.name || ' · lot ' || b.lot_number AS label,
                      CASE WHEN b.expires_on < $1::date THEN 'Périmé le ' ELSE 'Expire le ' END
                        || to_char(b.expires_on, 'DD/MM/YYYY') || ' · ' || b.quantity
                        || ' en stock' AS detail,
                      NULL::bigint AS amount, NULL AS author, NULL AS device
               FROM lot_balances b JOIN products p ON p.id = b.product_id
               WHERE b.quantity > 0 AND b.expires_on <= $1::date + $2::int
               ORDER BY b.expires_on, p.name LIMIT $3`,
              [dakarToday(now()), DEFAULT_EXPIRY_WARNING_DAYS, ITEMS_LIMIT],
            )
          ).map((r) => map('product', r));
        case 'open_issues': {
          const anomalies = await rows(
            `SELECT a.id, a.created_at AS at, 'Écart de caisse · ' || d.name AS label,
                    a.initial_note AS detail, a.gap_xof AS amount, u.full_name AS author,
                    NULL AS device, true AS pending
             FROM cash_anomalies a JOIN cash_drawers d ON d.id = a.drawer_id
             JOIN users u ON u.id = a.responsible_user_id
             WHERE ${OPEN_ANOMALY} AND ${BY('a.responsible_user_id', 3)}
             ORDER BY a.created_at DESC LIMIT $4`,
          );
          const requests = await rows(
            `SELECT r.id, r.created_at AS at,
                    CASE r.type WHEN 'sale_reversal' THEN 'Annulation / retour à valider'
                                WHEN 'price_change' THEN 'Changement de prix à valider'
                                ELSE 'Régularisation de stock à valider' END AS label,
                    r.reason AS detail, r.amount_xof AS amount, u.full_name AS author,
                    dv.name AS device, true AS pending
             FROM sensitive_requests r JOIN users u ON u.id = r.requested_by
             JOIN devices dv ON dv.id = r.device_id
             WHERE ${PENDING_REQUEST} AND ${BY('r.requested_by', 3)}
             ORDER BY r.created_at DESC LIMIT $4`,
          );
          return byTime([
            ...anomalies.map((r) => map('operation', r)),
            ...requests.map((r) => map('operation', r)),
            ...(await offlineRows(true)).map((r) => map('offline', r)),
          ]);
        }
      }
    });
  }

  /** Troisième clic : une opération, son auteur, son poste, ses heures et son historique. */
  async operation(auth: AuthContext, scope: DashboardScope, id: string): Promise<OperationDetail> {
    const detail = await this.db.withTenant(auth.tenantId, async (client) => {
      const who = await this.authors(client, auth, scope);
      const { rows } = await client.query<{
        id: string;
        type: string;
        author: string;
        device: string;
        drawer: string | null;
        local_ts: Date;
        server_ts: Date;
        amount_xof: string | null;
        reason: string | null;
        payload: Record<string, unknown>;
        linked_operation_id: string | null;
      }>(
        `SELECT o.id, o.type, u.full_name AS author, dv.name AS device, d.name AS drawer,
                o.local_ts, o.server_ts, o.amount_xof, o.reason, o.payload, o.linked_operation_id
         FROM operations o JOIN users u ON u.id = o.author_id
         JOIN devices dv ON dv.id = o.device_id
         LEFT JOIN cash_sessions cs ON cs.id = o.cash_session_id
         LEFT JOIN cash_drawers d ON d.id = cs.drawer_id
         WHERE o.id = $1 AND ${BY('o.author_id', 2)}`,
        [id, who],
      );
      const o = rows[0];
      if (!o) return null;
      const linked = o.linked_operation_id
        ? (
            await client.query<{ id: string; type: string; server_ts: Date }>(
              'SELECT id, type, server_ts FROM operations WHERE id = $1',
              [o.linked_operation_id],
            )
          ).rows[0]
        : undefined;
      const { rows: later } = await client.query<{
        id: string;
        type: string;
        server_ts: Date;
        author: string;
        reason: string | null;
      }>(
        `SELECT o.id, o.type, o.server_ts, u.full_name AS author, o.reason
         FROM operations o JOIN users u ON u.id = o.author_id
         WHERE o.id <> $1 AND (o.linked_operation_id = $1 OR o.payload->>'saleId' = $1::text
                               OR o.payload->>'requestId' = $1::text)
         ORDER BY o.server_ts`,
        [id],
      );
      const out: OperationDetail = {
        id: o.id,
        type: o.type,
        label: operationLabel(o.type),
        authorName: o.author,
        deviceName: o.device,
        drawerName: o.drawer,
        localTs: o.local_ts.toISOString(),
        serverTs: o.server_ts.toISOString(),
        amountXof: o.amount_xof === null ? null : Number(o.amount_xof),
        reason: o.reason,
        payload: o.payload,
        linked: linked
          ? {
              id: linked.id,
              label: operationLabel(linked.type),
              at: linked.server_ts.toISOString(),
            }
          : null,
        history: later.map((h) => ({
          id: h.id,
          label: operationLabel(h.type),
          at: h.server_ts.toISOString(),
          authorName: h.author,
          reason: h.reason,
        })),
        sale: null,
      };
      return out;
    });
    if (!detail) throw new NotFoundError('Opération introuvable');
    if (detail.type === 'sale.create') detail.sale = await this.sales.get(auth, id);
    return detail;
  }
}
