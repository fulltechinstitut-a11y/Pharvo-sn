import { Injectable } from '@nestjs/common';
import {
  cashDayBounds,
  cashDayOf,
  shiftPeriods,
  evaluatePermission,
  handoverOutcome,
  nonZeroGaps,
  type CashCount,
  type HandoverInput,
  type HandoverStatus,
  type PaymentMethod,
  type SettlementMethod,
  type CashMovementTotals,
  emptyCashMovementTotals,
} from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { now, PermissionsService } from '../access/permissions.service';
import { ConflictError, ForbiddenError, NotFoundError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { AccessLogService } from '../identity/access-log.service';
import { AuthService } from '../identity/auth.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';
import { AnomalyService, openAnomalyIfNeeded } from './anomaly.service';
import { isBackofficeDevice } from './open-session';
import { CashService, reconcileElectronic, type CashSessionView } from './cash.service';

export interface HandoverView {
  id: string;
  drawerName: string;
  deviceName: string;
  createdAt: string;
  fromSessionId: string;
  toSessionId: string;
  fromUserId: string;
  fromUserName: string;
  toUserId: string;
  toUserName: string;
  expectedXof: number;
  outgoingCountedXof: number;
  outgoingCount: CashCount | null;
  outgoingNote: string | null;
  incomingCountedXof: number;
  incomingCount: CashCount | null;
  incomingNote: string | null;
  /** Écart du sortant (compté par lui − attendu). */
  outgoingGapXof: number;
  /** Différence entre les deux comptes (entrant − sortant). */
  countDifferenceXof: number;
  status: HandoverStatus;
}

export interface ShiftReport {
  name: string;
  groupName: string | null;
  from: string;
  to: string;
  sales: { count: number; totalXof: number };
  handoverCount: number;
  /** Écarts d'espèces des sessions terminées pendant le shift. */
  gaps: { count: number; totalXof: number };
}

export interface DayReport {
  day: string;
  /** Journée de caisse : du premier relais au même relais le lendemain (ADR-0016). */
  period: { from: string; to: string };
  generatedAt: string;
  sales: { count: number; totalXof: number; byMethod: Record<PaymentMethod, number> };
  repayments: { count: number; totalXof: number; byMethod: Record<SettlementMethod, number> };
  /**
   * Annulations et retours appliqués dans la journée (ADR-0018), par moyen de remboursement ;
   * les demandes en attente n'y figurent pas. Ventes nettes = ventes − annulations.
   */
  reversals: {
    count: number;
    totalXof: number;
    byMethod: Record<PaymentMethod, number>;
    pendingCount: number;
  };
  /**
   * Remises exceptionnelles accordées dans la journée (ADR-0019). Les ventes sont déjà nettes
   * des remises : ce total dit ce qui a été cédé.
   */
  discounts: { count: number; totalXof: number };
  /** Entrées, sorties et dépôts de caisse de la journée (ADR-0020). */
  cashMovements: CashMovementTotals;
  netSalesXof: number;
  /** Sessions ouvertes pendant la journée (même partiellement). */
  sessions: (CashSessionView & { endedBy: 'close' | 'handover' | null })[];
  handovers: HandoverView[];
  /** Écarts des sessions terminées dans la journée. */
  gaps: { count: number; totalXof: number; shortXof: number; overXof: number };
  openNow: { count: number; expectedCashXof: number };
  /** Anomalies de caisse encore à traiter, toutes dates confondues. */
  openAnomalies: { count: number; gapXof: number };
  /** Découpage par shift (vide si l'officine n'a pas défini de shifts). */
  shifts: ShiftReport[];
  /**
   * Ventes hors-ligne (ADR-0024) : encaissées dans les caisses de la journée mais non
   * enregistrées (en attente ou rejetées), et ventes encore à résoudre, toutes dates confondues.
   */
  offlineSales: {
    unrecordedCount: number;
    unrecordedTotalXof: number;
    unrecordedCashXof: number;
    pendingCount: number;
  };
}

const HANDOVER_SELECT = `
  SELECT h.*, d.name AS drawer_name, dv.name AS device_name,
         fu.full_name AS from_user_name, tu.full_name AS to_user_name
  FROM cash_handovers h
  JOIN cash_drawers d ON d.id = h.drawer_id
  JOIN devices dv ON dv.id = h.device_id
  JOIN users fu ON fu.id = h.from_user_id
  JOIN users tu ON tu.id = h.to_user_id`;

interface HandoverRow {
  id: string;
  drawer_name: string;
  device_name: string;
  created_at: Date;
  from_session_id: string;
  to_session_id: string;
  from_user_id: string;
  from_user_name: string;
  to_user_id: string;
  to_user_name: string;
  expected_xof: string;
  outgoing_counted_xof: string;
  outgoing_count: CashCount | null;
  outgoing_note: string | null;
  incoming_counted_xof: string;
  incoming_count: CashCount | null;
  incoming_note: string | null;
  status: HandoverStatus;
}

function toView(r: HandoverRow): HandoverView {
  const expected = Number(r.expected_xof);
  const out = Number(r.outgoing_counted_xof);
  const inc = Number(r.incoming_counted_xof);
  const o = handoverOutcome(expected, out, inc, r.incoming_note);
  return {
    id: r.id,
    drawerName: r.drawer_name,
    deviceName: r.device_name,
    createdAt: r.created_at.toISOString(),
    fromSessionId: r.from_session_id,
    toSessionId: r.to_session_id,
    fromUserId: r.from_user_id,
    fromUserName: r.from_user_name,
    toUserId: r.to_user_id,
    toUserName: r.to_user_name,
    expectedXof: expected,
    outgoingCountedXof: out,
    outgoingCount: r.outgoing_count,
    outgoingNote: r.outgoing_note,
    incomingCountedXof: inc,
    incomingCount: r.incoming_count,
    incomingNote: r.incoming_note,
    outgoingGapXof: o.outgoingGapXof,
    countDifferenceXof: o.countDifferenceXof,
    status: r.status,
  };
}

const lockCash = (client: PoolClient, tenantId: string) =>
  client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`cash:${tenantId}`]);

/**
 * Passation de caisse et rapport de journée (S8, ADR-0013).
 * La passation ferme la session du sortant et ouvre celle de l'entrant dans une seule
 * transaction : la caisse n'est jamais fermée, aucune vente ne passe entre les deux.
 */
@Injectable()
export class HandoverService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
    private readonly cash: CashService,
    private readonly perms: PermissionsService,
    private readonly auth: AuthService,
    private readonly accessLog: AccessLogService,
    private readonly anomalies: AnomalyService,
  ) {}

  async handover(
    auth: AuthContext,
    input: HandoverInput,
  ): Promise<{ handover: HandoverView; closed: CashSessionView; opened: CashSessionView }> {
    const outcome = await this.db.withTenant(
      auth.tenantId,
      async (client): Promise<{ ok: true; id: string } | { ok: false; error: Error }> => {
        await lockCash(client, auth.tenantId);
        const already = await client.query<{ from_user_id: string }>(
          `SELECT from_user_id FROM cash_handovers WHERE id = $1`,
          [input.clientHandoverId],
        );
        if (already.rowCount) {
          if (already.rows[0]!.from_user_id !== auth.userId) {
            throw new ConflictError('Identifiant de passation déjà utilisé');
          }
          return { ok: true, id: input.clientHandoverId };
        }

        // Session du sortant, sur ce poste ou depuis le back-office (ADR-0034) ; verrou : les ventes en cours se terminent d'abord.
        const { rows } = await client.query<{ id: string; device_id: string; drawer_id: string }>(
          `SELECT id, device_id, drawer_id FROM cash_sessions
           WHERE user_id = $1 AND status = 'open' FOR UPDATE`,
          [auth.userId],
        );
        const session = rows[0];
        if (!session) throw new NotFoundError("Vous n'avez pas de session de caisse ouverte");
        if (
          session.device_id !== auth.deviceId &&
          !(await isBackofficeDevice(client, auth.deviceId))
        ) {
          throw new ConflictError(
            'Votre session de caisse a été ouverte sur un autre poste : passez-la depuis ce poste',
          );
        }

        // L'entrant s'identifie sur le poste (identifiant + PIN ou mot de passe).
        const refuse = async (reason: string, message: string) => {
          await this.accessLog.recordWith(client, auth.tenantId, {
            event: 'cash.handover_refused',
            userId: auth.userId,
            deviceId: auth.deviceId,
            sessionId: auth.sessionId,
            detail: { incomingLogin: input.incomingUser.login, reason },
          });
          return { ok: false as const, error: new ForbiddenError(message) };
        };
        const check = await this.auth.verifyCosignerWith(
          client,
          input.incomingUser.login,
          input.incomingUser.secret,
        );
        if (!check.ok) {
          return refuse(
            check.reason,
            check.reason === 'locked'
              ? "Compte de l'entrant verrouillé temporairement"
              : "Identifiant ou code de l'entrant incorrect",
          );
        }
        if (check.userId === auth.userId) {
          return refuse('self', 'L’entrant doit être une autre personne');
        }
        const at = now();
        if (!check.isOwner) {
          const eff = await this.perms.effectiveWith(
            client,
            { userId: check.userId, isOwner: false },
            at,
          );
          const ctx = {
            now: at,
            // L'entrant vendra sur le poste de la session, pas sur le back-office.
            deviceId: session.device_id,
            activeGroupIds: eff.activeGroups.map((g) => g.id),
            amountXof: null,
          };
          const may =
            evaluatePermission(eff.permissions, 'cash_session', 'create', ctx).allowed &&
            evaluatePermission(eff.permissions, 'handover', 'create', ctx).allowed;
          if (!may) {
            return refuse(
              'no_permission',
              "L'entrant n'a pas le droit de reprendre une caisse (Session de caisse et Passation — créer)",
            );
          }
        }
        const busy = await client.query<{ name: string }>(
          `SELECT d.name FROM cash_sessions s JOIN cash_drawers d ON d.id = s.drawer_id
           WHERE s.user_id = $1 AND s.status = 'open'`,
          [check.userId],
        );
        if (busy.rowCount) {
          throw new ConflictError(
            `L'entrant a déjà une session ouverte sur « ${busy.rows[0]!.name} » : il doit d'abord la fermer`,
          );
        }
        const reused = await client.query(`SELECT 1 FROM operations WHERE id = $1`, [
          input.clientSessionId,
        ]);
        if (reused.rowCount) throw new ConflictError('Identifiant de session déjà utilisé');

        const [view] = await this.cash.load(client, [session.id]);
        const expected = view!.totals.expectedCashXof;
        const electronic = reconcileElectronic(view!.totals, input.outgoing.electronic);
        const result = handoverOutcome(
          expected,
          input.outgoing.countedXof,
          input.incoming.countedXof,
          input.incoming.note,
        );

        // 1. Passation (opération du sortant) : clôt sa session.
        const handoverOp = {
          ...governanceOp(auth, 'cash.handover', {
            drawerId: session.drawer_id,
            toUserId: check.userId,
            toSessionId: input.clientSessionId,
            expectedXof: expected,
            outgoing: input.outgoing,
            incoming: input.incoming,
            outgoingGapXof: result.outgoingGapXof,
            countDifferenceXof: result.countDifferenceXof,
            status: result.status,
            electronic,
          }),
          id: input.clientHandoverId,
          cashSessionId: session.id,
          amountXof: input.outgoing.countedXof,
        };
        await this.journal.appendWith(client, auth.tenantId, handoverOp);
        await client.query(
          `UPDATE cash_sessions SET status = 'closed', closed_at = $2, close_operation_id = $3,
             closing_counted_xof = $4, closing_count = $5, closing_expected_xof = $6,
             closing_note = $7, closing_electronic = $8, closing_electronic_expected = $9
           WHERE id = $1`,
          [
            session.id,
            at,
            handoverOp.id,
            input.outgoing.countedXof,
            input.outgoing.count ? JSON.stringify(input.outgoing.count) : null,
            expected,
            input.outgoing.note,
            electronic ? JSON.stringify(electronic.declared) : null,
            electronic ? JSON.stringify(electronic.expected) : null,
          ],
        );

        // 2. Ouverture de la session de l'entrant (opération de l'entrant), même caisse, même poste.
        const openOp = {
          ...governanceOp({ ...auth, userId: check.userId }, 'cash.session.open', {
            drawerId: session.drawer_id,
            floatXof: input.incoming.countedXof,
            count: input.incoming.count,
            fromHandoverId: handoverOp.id,
          }),
          id: input.clientSessionId,
          cashSessionId: input.clientSessionId,
          amountXof: input.incoming.countedXof,
        };
        await this.journal.appendWith(client, auth.tenantId, openOp);
        await client.query(
          `INSERT INTO cash_sessions (id, tenant_id, drawer_id, user_id, device_id,
             opening_float_xof, opening_count, opened_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            openOp.id,
            auth.tenantId,
            session.drawer_id,
            check.userId,
            session.device_id,
            input.incoming.countedXof,
            input.incoming.count ? JSON.stringify(input.incoming.count) : null,
            at,
          ],
        );
        await client.query(
          `INSERT INTO cash_handovers (id, tenant_id, drawer_id, device_id, from_session_id,
             to_session_id, from_user_id, to_user_id, expected_xof, outgoing_counted_xof,
             outgoing_count, outgoing_note, incoming_counted_xof, incoming_count, incoming_note,
             status, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
          [
            handoverOp.id,
            auth.tenantId,
            session.drawer_id,
            session.device_id,
            session.id,
            openOp.id,
            auth.userId,
            check.userId,
            expected,
            input.outgoing.countedXof,
            input.outgoing.count ? JSON.stringify(input.outgoing.count) : null,
            input.outgoing.note,
            input.incoming.countedXof,
            input.incoming.count ? JSON.stringify(input.incoming.count) : null,
            input.incoming.note?.trim() || null,
            result.status,
            at,
          ],
        );
        // Écart du sortant ou réserve de l'entrant : une anomalie s'ouvre (ADR-0014).
        await openAnomalyIfNeeded(client, {
          operationId: handoverOp.id,
          tenantId: auth.tenantId,
          cashSessionId: session.id,
          drawerId: session.drawer_id,
          responsibleUserId: auth.userId,
          expectedXof: expected,
          countedXof: input.outgoing.countedXof,
          gapXof: result.outgoingGapXof,
          electronicGaps: electronic ? nonZeroGaps(electronic.gaps) : null,
          note:
            result.status === 'reserved'
              ? (input.incoming.note ?? input.outgoing.note)
              : input.outgoing.note,
          handover: {
            id: handoverOp.id,
            incomingUserId: check.userId,
            reserved: result.status === 'reserved',
            countDifferenceXof: result.countDifferenceXof,
          },
          at,
        });
        return { ok: true, id: handoverOp.id };
      },
    );
    if (!outcome.ok) throw outcome.error;
    return this.db.withTenant(auth.tenantId, async (client) => {
      const handover = await this.loadOne(client, outcome.id);
      const [closed, opened] = await this.cash.load(client, [
        handover.fromSessionId,
        handover.toSessionId,
      ]);
      return { handover, closed: closed!, opened: opened! };
    });
  }

  async list(auth: AuthContext, opts: { onlyMine: boolean; limit: number }) {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<HandoverRow>(
        `${HANDOVER_SELECT}
         ${opts.onlyMine ? 'WHERE h.from_user_id = $2 OR h.to_user_id = $2' : ''}
         ORDER BY h.created_at DESC LIMIT $1`,
        opts.onlyMine ? [opts.limit, auth.userId] : [opts.limit],
      );
      return rows.map(toView);
    });
  }

  private async loadOne(client: PoolClient, id: string): Promise<HandoverView> {
    const { rows } = await client.query<HandoverRow>(`${HANDOVER_SELECT} WHERE h.id = $1`, [id]);
    if (!rows[0]) throw new NotFoundError('Passation introuvable');
    return toView(rows[0]);
  }

  /**
   * Rapport d'une journée de caisse, sans fermer les caisses. La journée suit le premier relais
   * (ADR-0016) ; sans date, celle en cours.
   */
  async dayReport(auth: AuthContext, requestedDay: string | null): Promise<DayReport> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const shiftList = await this.cash.shiftsWith(client);
      const day = requestedDay ?? cashDayOf(now(), shiftList);
      const { from, to } = cashDayBounds(day, shiftList);
      const byMethod = { cash: 0, wave: 0, orange_money: 0, card: 0, credit: 0 } as Record<
        PaymentMethod,
        number
      >;
      const { rows: s } = await client.query<{ n: string; total: string }>(
        `SELECT count(*) AS n, coalesce(sum(total_xof), 0) AS total FROM sales
         WHERE created_at >= $1 AND created_at < $2`,
        [from, to],
      );
      const { rows: pays } = await client.query<{ method: PaymentMethod; amount: string }>(
        `SELECT p.method, sum(p.amount_xof) AS amount
         FROM sale_payments_effective p JOIN sales s ON s.id = p.sale_id
         WHERE s.created_at >= $1 AND s.created_at < $2 GROUP BY p.method`,
        [from, to],
      );
      for (const p of pays) byMethod[p.method] = Number(p.amount);

      const repaidBy = { cash: 0, wave: 0, orange_money: 0, card: 0 } as Record<
        SettlementMethod,
        number
      >;
      const { rows: rep } = await client.query<{
        method: SettlementMethod;
        n: string;
        amount: string;
      }>(
        `SELECT method, count(*) AS n, sum(amount_xof) AS amount FROM customer_credit_entries
         WHERE kind = 'repayment' AND created_at >= $1 AND created_at < $2 GROUP BY method`,
        [from, to],
      );
      let repCount = 0;
      let repTotal = 0;
      for (const r of rep) {
        repaidBy[r.method] = Number(r.amount);
        repCount += Number(r.n);
        repTotal += Number(r.amount);
      }

      const { rows: ids } = await client.query<{ id: string }>(
        `SELECT id FROM cash_sessions
         WHERE opened_at < $2 AND (closed_at IS NULL OR closed_at >= $1)
         ORDER BY opened_at`,
        [from, to],
      );
      const sessions = await this.cash.load(
        client,
        ids.map((r) => r.id),
      );
      const { rows: hrows } = await client.query<HandoverRow>(
        `${HANDOVER_SELECT} WHERE h.created_at >= $1 AND h.created_at < $2
         ORDER BY h.created_at`,
        [from, to],
      );
      const handovers = hrows.map(toView);
      const byHandover = new Set(
        (
          await client.query<{ from_session_id: string }>(
            `SELECT from_session_id FROM cash_handovers WHERE from_session_id = ANY($1::uuid[])`,
            [sessions.map((x) => x.id)],
          )
        ).rows.map((r) => r.from_session_id),
      );

      const gaps = { count: 0, totalXof: 0, shortXof: 0, overXof: 0 };
      for (const x of sessions) {
        if (x.closedAt && x.closingGapXof !== null) {
          const t = new Date(x.closedAt).getTime();
          if (t >= from.getTime() && t < to.getTime() && x.closingGapXof !== 0) {
            gaps.count++;
            gaps.totalXof += x.closingGapXof;
            if (x.closingGapXof < 0) gaps.shortXof += -x.closingGapXof;
            else gaps.overXof += x.closingGapXof;
          }
        }
      }
      const reversedBy = { cash: 0, wave: 0, orange_money: 0, card: 0, credit: 0 } as Record<
        PaymentMethod,
        number
      >;
      const { rows: rv } = await client.query<{ n: string; total: string }>(
        `SELECT count(*) AS n, coalesce(sum(total_xof), 0) AS total FROM sale_reversals
         WHERE created_at >= $1 AND created_at < $2`,
        [from, to],
      );
      const { rows: rvm } = await client.query<{ method: PaymentMethod; amount: string }>(
        `SELECT f.method, sum(f.amount_xof) AS amount
         FROM sale_reversal_refunds f JOIN sale_reversals r ON r.id = f.reversal_id
         WHERE r.created_at >= $1 AND r.created_at < $2 GROUP BY f.method`,
        [from, to],
      );
      for (const m of rvm) reversedBy[m.method] = Number(m.amount);
      const { rows: pend } = await client.query<{ n: string }>(
        `SELECT count(*) AS n FROM sensitive_requests r
         WHERE r.type = 'sale_reversal'
           AND NOT EXISTS (SELECT 1 FROM sensitive_decisions d WHERE d.request_id = r.id)
           AND NOT EXISTS (SELECT 1 FROM sale_reversals v WHERE v.request_id = r.id)`,
      );
      const reversalsTotal = Number(rv[0]!.total);
      const { rows: disc } = await client.query<{ n: string; total: string }>(
        `SELECT count(*) AS n, coalesce(sum(sd.amount_xof), 0) AS total
         FROM sale_discounts sd JOIN sales s ON s.id = sd.sale_id
         WHERE s.created_at >= $1 AND s.created_at < $2`,
        [from, to],
      );
      const movements = emptyCashMovementTotals();
      const { rows: mv } = await client.query<{ kind: string; n: string; total: string }>(
        `SELECT kind, count(*) AS n, sum(amount_xof) AS total FROM cash_movements
         WHERE created_at >= $1 AND created_at < $2 GROUP BY kind`,
        [from, to],
      );
      for (const m of mv) {
        movements.count += Number(m.n);
        if (m.kind === 'in') movements.inXof = Number(m.total);
        else if (m.kind === 'out') movements.outXof = Number(m.total);
        else movements.depositsXof = Number(m.total);
      }

      const open = await client.query<{ id: string }>(
        `SELECT id FROM cash_sessions WHERE status = 'open'`,
      );
      const openViews = await this.cash.load(
        client,
        open.rows.map((r) => r.id),
      );
      // Découpage par shift : ventes, passations et écarts de chaque période.
      const groupNames = new Map(
        (
          await client.query<{ id: string; name: string }>(
            `SELECT id, name FROM groups WHERE id = ANY($1::uuid[])`,
            [shiftList.map((x) => x.groupId).filter(Boolean)],
          )
        ).rows.map((g) => [g.id, g.name]),
      );
      const shifts: ShiftReport[] = [];
      for (const p of shiftPeriods(day, shiftList)) {
        const { rows: ps } = await client.query<{ n: string; total: string }>(
          `SELECT count(*) AS n, coalesce(sum(total_xof), 0) AS total FROM sales
           WHERE created_at >= $1 AND created_at < $2`,
          [p.from, p.to],
        );
        const inShift = (iso: string | null) =>
          iso !== null && new Date(iso) >= p.from && new Date(iso) < p.to;
        const ended = sessions.filter(
          (x) => inShift(x.closedAt) && x.closingGapXof !== null && x.closingGapXof !== 0,
        );
        shifts.push({
          name: p.name,
          groupName: p.groupId ? (groupNames.get(p.groupId) ?? null) : null,
          from: p.from.toISOString(),
          to: p.to.toISOString(),
          sales: { count: Number(ps[0]!.n), totalXof: Number(ps[0]!.total) },
          handoverCount: handovers.filter((h) => inShift(h.createdAt)).length,
          gaps: {
            count: ended.length,
            totalXof: ended.reduce((sum, x) => sum + x.closingGapXof!, 0),
          },
        });
      }
      const { rows: offlinePending } = await client.query<{ n: string }>(
        `SELECT count(*) AS n FROM offline_sale_issues i
         WHERE NOT EXISTS (SELECT 1 FROM offline_sale_decisions d WHERE d.issue_id = i.id)`,
      );
      const offlineSales = {
        unrecordedCount: 0,
        unrecordedTotalXof: 0,
        unrecordedCashXof: 0,
        pendingCount: Number(offlinePending[0]!.n),
      };
      for (const x of sessions) {
        offlineSales.unrecordedCount += x.totals.offlineUnrecorded.count;
        offlineSales.unrecordedTotalXof += x.totals.offlineUnrecorded.totalXof;
        offlineSales.unrecordedCashXof += x.totals.offlineUnrecorded.cashXof;
      }
      return {
        day,
        offlineSales,
        period: { from: from.toISOString(), to: to.toISOString() },
        generatedAt: now().toISOString(),
        sales: { count: Number(s[0]!.n), totalXof: Number(s[0]!.total), byMethod },
        repayments: { count: repCount, totalXof: repTotal, byMethod: repaidBy },
        reversals: {
          count: Number(rv[0]!.n),
          totalXof: reversalsTotal,
          byMethod: reversedBy,
          pendingCount: Number(pend[0]!.n),
        },
        discounts: { count: Number(disc[0]!.n), totalXof: Number(disc[0]!.total) },
        cashMovements: movements,
        netSalesXof: Number(s[0]!.total) - reversalsTotal,
        sessions: sessions.map((x) => ({
          ...x,
          endedBy: x.status === 'open' ? null : byHandover.has(x.id) ? 'handover' : 'close',
        })),
        handovers,
        gaps,
        openNow: {
          count: openViews.length,
          expectedCashXof: openViews.reduce((sum, v) => sum + v.totals.expectedCashXof, 0),
        },
        openAnomalies: await this.anomalies.countOpenWith(client),
        shifts,
      };
    });
  }
}
