import { Injectable } from '@nestjs/common';
import {
  cashGap,
  expectedCash,
  POS_LOCK_MINUTES_DEFAULT,
  type CashCount,
  type CashMovementTotals,
  emptyCashMovementTotals,
  type CashDrawerStatus,
  type CloseCashSessionInput,
  type OpenCashSessionInput,
  type PaymentMethod,
  type SettlementMethod,
  ELECTRONIC_METHODS,
  electronicGaps,
  expectedElectronic,
  nonZeroGaps,
  type ElectronicAmounts,
  shiftsSchema,
  type Shift,
} from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { offlineUnrecordedBySession, type OfflineUnrecorded } from '../sales/offline-attribution';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { openAnomalyIfNeeded } from './anomaly.service';
import { JournalService } from '../journal/journal.service';

/** Appareil de type « back-office » : il peut ouvrir ou fermer la caisse d'un poste (ADR-0034). */
async function isBackofficeDevice(client: PoolClient, deviceId: string): Promise<boolean> {
  const { rowCount } = await client.query(
    `SELECT 1 FROM devices WHERE id = $1 AND kind = 'backoffice'`,
    [deviceId],
  );
  return Boolean(rowCount);
}

export interface CashTotals {
  saleCount: number;
  salesTotalXof: number;
  /** Encaissements par moyen de paiement (espèces : part en espèces, monnaie déduite). */
  byMethod: Record<PaymentMethod, number>;
  /** Remboursements de crédit client encaissés dans la session (ADR-0012). */
  repayments: { count: number; totalXof: number; byMethod: Record<SettlementMethod, number> };
  /** Annulations et retours dont les espèces sont sorties de cette caisse (ADR-0018). */
  refunds: { count: number; cashXof: number };
  /** Entrées, sorties et dépôts de la session (ADR-0020). */
  movements: CashMovementTotals;
  /**
   * Ventes hors-ligne encaissées dans cette caisse mais non enregistrées (en attente de décision
   * ou rejetées, ADR-0024) : elles expliquent un excédent ; le fonds théorique ne les compte pas.
   */
  offlineUnrecorded: OfflineUnrecorded;
  /** Fonds théorique espèces, recalculé à chaque lecture. */
  expectedCashXof: number;
}

export interface CashSessionView {
  id: string;
  drawerId: string;
  drawerName: string;
  userId: string;
  userName: string;
  deviceId: string;
  deviceName: string;
  status: 'open' | 'closed';
  openedAt: string;
  openingFloatXof: number;
  openingCount: CashCount | null;
  closedAt: string | null;
  closingCountedXof: number | null;
  closingCount: CashCount | null;
  closingExpectedXof: number | null;
  closingGapXof: number | null;
  closingNote: string | null;
  /** Rapprochement des paiements électroniques à la fin de la session (ADR-0015). */
  closingElectronic: {
    declared: ElectronicAmounts;
    expected: ElectronicAmounts;
    gaps: ElectronicAmounts;
  } | null;
  totals: CashTotals;
}

/**
 * Rapprochement des paiements électroniques d'une session qui se termine (ADR-0015).
 * Sans déclaration, refusé dès qu'un paiement électronique est attendu ; sinon rien à rapprocher.
 */
export function reconcileElectronic(
  totals: CashTotals,
  declared: ElectronicAmounts | null,
): { declared: ElectronicAmounts; expected: ElectronicAmounts; gaps: ElectronicAmounts } | null {
  const expected = expectedElectronic(totals.byMethod, totals.repayments.byMethod);
  if (!declared) {
    if (ELECTRONIC_METHODS.some((m) => expected[m] !== 0)) {
      throw new ValidationError(
        'Saisissez les totaux Wave, Orange Money et carte vus sur vos relevés',
      );
    }
    return null;
  }
  return { declared, expected, gaps: electronicGaps(declared, expected) };
}

export interface CashDrawerView {
  id: string;
  name: string;
  status: CashDrawerStatus;
  openSession: { id: string; userName: string; deviceName: string; openedAt: string } | null;
}

interface SessionRow {
  id: string;
  drawer_id: string;
  drawer_name: string;
  user_id: string;
  user_name: string;
  device_id: string;
  device_name: string;
  status: 'open' | 'closed';
  opened_at: Date;
  opening_float_xof: string;
  opening_count: CashCount | null;
  closed_at: Date | null;
  closing_counted_xof: string | null;
  closing_count: CashCount | null;
  closing_expected_xof: string | null;
  closing_note: string | null;
  closing_electronic: ElectronicAmounts | null;
  closing_electronic_expected: ElectronicAmounts | null;
}

const SESSION_SELECT = `
  SELECT s.id, s.drawer_id, d.name AS drawer_name, s.user_id, u.full_name AS user_name,
         s.device_id, dv.name AS device_name, s.status, s.opened_at, s.opening_float_xof,
         s.opening_count, s.closed_at, s.closing_counted_xof, s.closing_count,
         s.closing_expected_xof, s.closing_note, s.closing_electronic,
         s.closing_electronic_expected
  FROM cash_sessions s
  JOIN cash_drawers d ON d.id = s.drawer_id
  JOIN users u ON u.id = s.user_id
  JOIN devices dv ON dv.id = s.device_id`;

const lockCash = (client: PoolClient, tenantId: string) =>
  client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`cash:${tenantId}`]);

/**
 * Caisse H24 (S7, ADR-0011) : caisses, sessions de caisse et réglages des postes.
 * Ouverture et fermeture sont des opérations du journal. Le fonds théorique est recalculé à
 * partir des ventes de la session ; il n'est jamais saisi.
 */
@Injectable()
export class CashService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
  ) {}

  // --- Réglages ------------------------------------------------------------------------------

  async settings(auth: AuthContext): Promise<{ lockMinutes: number; shifts: Shift[] }> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<{ pos_lock_minutes: number }>(
        `SELECT pos_lock_minutes FROM tenant_settings`,
      );
      return {
        lockMinutes: rows[0]?.pos_lock_minutes ?? POS_LOCK_MINUTES_DEFAULT,
        shifts: await this.shiftsWith(client),
      };
    });
  }

  /** Shifts de l'officine (ADR-0016) ; une valeur illisible compte comme « aucun shift ». */
  async shiftsWith(client: PoolClient): Promise<Shift[]> {
    const { rows } = await client.query<{ shifts: unknown }>(`SELECT shifts FROM tenant_settings`);
    const parsed = shiftsSchema.safeParse(rows[0]?.shifts ?? []);
    return parsed.success ? parsed.data : [];
  }

  /** Remplace les shifts de l'officine ; une équipe rattachée doit exister et être active. */
  async updateShifts(auth: AuthContext, shifts: Shift[]): Promise<{ shifts: Shift[] }> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      await client.query(`SELECT 1 FROM tenant_settings FOR UPDATE`);
      const before = await this.shiftsWith(client);
      const groupIds = [...new Set(shifts.map((s) => s.groupId).filter((g): g is string => !!g))];
      if (groupIds.length) {
        const { rows } = await client.query<{ id: string }>(
          `SELECT id FROM groups WHERE id = ANY($1::uuid[]) AND status = 'active'`,
          [groupIds],
        );
        if (rows.length !== groupIds.length) {
          throw new ValidationError('Équipe introuvable ou archivée');
        }
      }
      if (JSON.stringify(before) === JSON.stringify(shifts)) return { shifts };
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'settings.shifts.update', { before, after: shifts }),
      );
      await client.query(
        `INSERT INTO tenant_settings (tenant_id, shifts, updated_by)
         VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id) DO UPDATE
           SET shifts = EXCLUDED.shifts, updated_at = now(), updated_by = EXCLUDED.updated_by`,
        [auth.tenantId, JSON.stringify(shifts), auth.userId],
      );
      return { shifts };
    });
  }

  async updateSettings(auth: AuthContext, lockMinutes: number): Promise<{ lockMinutes: number }> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<{ pos_lock_minutes: number }>(
        `SELECT pos_lock_minutes FROM tenant_settings FOR UPDATE`,
      );
      const before = rows[0]?.pos_lock_minutes ?? POS_LOCK_MINUTES_DEFAULT;
      if (before === lockMinutes) return { lockMinutes };
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'settings.pos.update', {
          before: { lockMinutes: before },
          after: { lockMinutes },
        }),
      );
      await client.query(
        `INSERT INTO tenant_settings (tenant_id, pos_lock_minutes, updated_by)
         VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id) DO UPDATE
           SET pos_lock_minutes = EXCLUDED.pos_lock_minutes, updated_at = now(),
               updated_by = EXCLUDED.updated_by`,
        [auth.tenantId, lockMinutes, auth.userId],
      );
      return { lockMinutes };
    });
  }

  // --- Caisses -------------------------------------------------------------------------------

  async listDrawers(auth: AuthContext): Promise<CashDrawerView[]> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<{
        id: string;
        name: string;
        status: CashDrawerStatus;
        session_id: string | null;
        user_name: string | null;
        device_name: string | null;
        opened_at: Date | null;
      }>(
        `SELECT d.id, d.name, d.status, s.id AS session_id, u.full_name AS user_name,
                dv.name AS device_name, s.opened_at
         FROM cash_drawers d
         LEFT JOIN cash_sessions s ON s.drawer_id = d.id AND s.status = 'open'
         LEFT JOIN users u ON u.id = s.user_id
         LEFT JOIN devices dv ON dv.id = s.device_id
         ORDER BY lower(d.name), d.id`,
      );
      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        status: r.status,
        openSession: r.session_id
          ? {
              id: r.session_id,
              userName: r.user_name!,
              deviceName: r.device_name!,
              openedAt: r.opened_at!.toISOString(),
            }
          : null,
      }));
    });
  }

  async createDrawer(auth: AuthContext, name: string): Promise<CashDrawerView> {
    const id = await this.db.withTenant(auth.tenantId, async (client) => {
      const op = governanceOp(auth, 'cash.drawer.create', { name });
      await this.journal.appendWith(client, auth.tenantId, op);
      try {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO cash_drawers (tenant_id, name, created_by) VALUES ($1, $2, $3)
           RETURNING id`,
          [auth.tenantId, name, auth.userId],
        );
        return rows[0]!.id;
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          throw new ConflictError('Une caisse porte déjà ce nom');
        }
        throw err;
      }
    });
    return (await this.listDrawers(auth)).find((d) => d.id === id)!;
  }

  async setDrawerStatus(
    auth: AuthContext,
    id: string,
    status: CashDrawerStatus,
    reason: string,
  ): Promise<CashDrawerView> {
    await this.db.withTenant(auth.tenantId, async (client) => {
      await lockCash(client, auth.tenantId);
      const { rows } = await client.query<{ name: string; status: CashDrawerStatus }>(
        `SELECT name, status FROM cash_drawers WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const drawer = rows[0];
      if (!drawer) throw new NotFoundError('Caisse introuvable');
      if (drawer.status === status) return;
      if (status !== 'available') {
        const open = await client.query(
          `SELECT 1 FROM cash_sessions WHERE drawer_id = $1 AND status = 'open'`,
          [id],
        );
        if (open.rowCount) {
          throw new ConflictError(
            `Une session est ouverte sur « ${drawer.name} » : elle doit d'abord être fermée`,
          );
        }
      }
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(
          auth,
          'cash.drawer.status',
          { drawerId: id, before: drawer.status, after: status },
          reason,
        ),
      );
      await client.query(`UPDATE cash_drawers SET status = $2 WHERE id = $1`, [id, status]);
    });
    return (await this.listDrawers(auth)).find((d) => d.id === id)!;
  }

  // --- Sessions de caisse --------------------------------------------------------------------

  async listPosDevices(auth: AuthContext): Promise<{ id: string; name: string }[]> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<{ id: string; name: string }>(
        `SELECT id, name FROM devices WHERE kind = 'pos' AND status = 'active' ORDER BY name, id`,
      );
      return rows;
    });
  }

  /** Session ouverte de l'utilisateur connecté (null s'il n'en a pas). */
  async current(auth: AuthContext): Promise<CashSessionView | null> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `SELECT id FROM cash_sessions WHERE user_id = $1 AND status = 'open'`,
        [auth.userId],
      );
      return rows[0] ? ((await this.load(client, [rows[0].id]))[0] ?? null) : null;
    });
  }

  async open(auth: AuthContext, input: OpenCashSessionInput): Promise<CashSessionView> {
    const id = await this.db.withTenant(auth.tenantId, async (client) => {
      await lockCash(client, auth.tenantId);
      // Renvoi de la même demande (réseau instable) : même session, pas de doublon.
      const already = await client.query<{ user_id: string }>(
        `SELECT user_id FROM cash_sessions WHERE id = $1`,
        [input.clientSessionId],
      );
      if (already.rowCount) {
        if (already.rows[0]!.user_id !== auth.userId) {
          throw new ConflictError('Identifiant de session déjà utilisé');
        }
        return input.clientSessionId;
      }

      const mine = await client.query<{ drawer_name: string }>(
        `SELECT d.name AS drawer_name FROM cash_sessions s
         JOIN cash_drawers d ON d.id = s.drawer_id
         WHERE s.user_id = $1 AND s.status = 'open'`,
        [auth.userId],
      );
      if (mine.rowCount) {
        throw new ConflictError(
          `Vous avez déjà une session ouverte sur « ${mine.rows[0]!.drawer_name} »`,
        );
      }
      const { rows: drawers } = await client.query<{ name: string; status: CashDrawerStatus }>(
        `SELECT name, status FROM cash_drawers WHERE id = $1`,
        [input.drawerId],
      );
      const drawer = drawers[0];
      if (!drawer) throw new NotFoundError('Caisse introuvable');
      if (drawer.status !== 'available') {
        throw new ConflictError(
          `« ${drawer.name} » est ${drawer.status === 'blocked' ? 'bloquée' : 'en maintenance'}`,
        );
      }
      const taken = await client.query<{ full_name: string }>(
        `SELECT u.full_name FROM cash_sessions s JOIN users u ON u.id = s.user_id
         WHERE s.drawer_id = $1 AND s.status = 'open'`,
        [input.drawerId],
      );
      if (taken.rowCount) {
        throw new ConflictError(
          `« ${drawer.name} » est déjà ouverte par ${taken.rows[0]!.full_name}`,
        );
      }

      const deviceId = input.deviceId ?? auth.deviceId;
      if (deviceId !== auth.deviceId) {
        if (!(await isBackofficeDevice(client, auth.deviceId))) {
          throw new ConflictError('Un poste de caisse n’ouvre que sa propre session');
        }
        const target = await client.query(
          `SELECT 1 FROM devices WHERE id = $1 AND kind = 'pos' AND status = 'active'`,
          [deviceId],
        );
        if (!target.rowCount) throw new NotFoundError('Appareil de caisse introuvable');
      }

      const op = {
        ...governanceOp(auth, 'cash.session.open', {
          drawerId: input.drawerId,
          ...(deviceId === auth.deviceId ? {} : { forDeviceId: deviceId }),
          floatXof: input.floatXof,
          count: input.count,
        }),
        id: input.clientSessionId,
        cashSessionId: input.clientSessionId,
        amountXof: input.floatXof,
      };
      await this.journal.appendWith(client, auth.tenantId, op);
      await client.query(
        `INSERT INTO cash_sessions (id, tenant_id, drawer_id, user_id, device_id,
           opening_float_xof, opening_count)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          op.id,
          auth.tenantId,
          input.drawerId,
          auth.userId,
          deviceId,
          input.floatXof,
          input.count ? JSON.stringify(input.count) : null,
        ],
      );
      return op.id;
    });
    return (await this.get(auth, id))!;
  }

  /**
   * Fermeture par la personne responsable, sur le poste de la session ou depuis le back-office
   * (ADR-0034), jamais depuis un autre poste de caisse : elle déclare les espèces comptées ; l'écart avec le fonds théorique est enregistré.
   * Un écart ouvre une anomalie de caisse, suivie jusqu'à sa conclusion (ADR-0014).
   */
  async close(auth: AuthContext, input: CloseCashSessionInput): Promise<CashSessionView> {
    const id = await this.db.withTenant(auth.tenantId, async (client) => {
      await lockCash(client, auth.tenantId);
      // Verrou de la ligne : une vente en cours sur cette session se termine avant la fermeture.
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
          'Votre session de caisse a été ouverte sur un autre poste : fermez-la depuis ce poste',
        );
      }
      const [view] = await this.load(client, [session.id]);
      const expected = view!.totals.expectedCashXof;
      const gap = cashGap(input.countedXof, expected);
      const electronic = reconcileElectronic(view!.totals, input.electronic);
      const op = {
        ...governanceOp(auth, 'cash.session.close', {
          countedXof: input.countedXof,
          expectedXof: expected,
          gapXof: gap,
          count: input.count,
          note: input.note,
          electronic,
        }),
        cashSessionId: session.id,
        amountXof: input.countedXof,
      };
      await this.journal.appendWith(client, auth.tenantId, op);
      await client.query(
        `UPDATE cash_sessions SET status = 'closed', closed_at = now(), close_operation_id = $2,
           closing_counted_xof = $3, closing_count = $4, closing_expected_xof = $5,
           closing_note = $6, closing_electronic = $7, closing_electronic_expected = $8
         WHERE id = $1`,
        [
          session.id,
          op.id,
          input.countedXof,
          input.count ? JSON.stringify(input.count) : null,
          expected,
          input.note,
          electronic ? JSON.stringify(electronic.declared) : null,
          electronic ? JSON.stringify(electronic.expected) : null,
        ],
      );
      // Écart : une anomalie s'ouvre, au nom de la personne qui ferme (ADR-0014).
      await openAnomalyIfNeeded(client, {
        operationId: op.id,
        tenantId: auth.tenantId,
        cashSessionId: session.id,
        drawerId: session.drawer_id,
        responsibleUserId: auth.userId,
        expectedXof: expected,
        countedXof: input.countedXof,
        gapXof: gap,
        electronicGaps: electronic ? nonZeroGaps(electronic.gaps) : null,
        note: input.note,
      });
      return session.id;
    });
    return (await this.get(auth, id))!;
  }

  async get(auth: AuthContext, id: string): Promise<CashSessionView | null> {
    return this.db.withTenant(
      auth.tenantId,
      async (client) => (await this.load(client, [id]))[0] ?? null,
    );
  }

  async list(
    auth: AuthContext,
    opts: { status?: 'open' | 'closed'; onlyMine: boolean; limit: number },
  ): Promise<CashSessionView[]> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const where: string[] = [];
      const params: unknown[] = [opts.limit];
      if (opts.status) {
        params.push(opts.status);
        where.push(`status = $${params.length}`);
      }
      if (opts.onlyMine) {
        params.push(auth.userId);
        where.push(`user_id = $${params.length}`);
      }
      const { rows } = await client.query<{ id: string }>(
        `SELECT id FROM cash_sessions ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY (status = 'open') DESC, opened_at DESC LIMIT $1`,
        params,
      );
      return this.load(
        client,
        rows.map((r) => r.id),
      );
    });
  }

  /** Sessions lues dans la transaction en cours (passation, rapport). */
  async load(client: PoolClient, ids: string[]): Promise<CashSessionView[]> {
    if (!ids.length) return [];
    const { rows } = await client.query<SessionRow>(
      `${SESSION_SELECT} WHERE s.id = ANY($1::uuid[])`,
      [ids],
    );
    const totals = await this.totals(client, ids);
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids
      .map((id) => byId.get(id))
      .filter((r): r is SessionRow => r !== undefined)
      .map((r) => {
        const t = totals.get(r.id)!;
        const float = Number(r.opening_float_xof);
        const expectedNow = expectedCash({
          openingFloatXof: float,
          cashSalesXof: t.byMethod.cash,
          creditRepaymentsCashXof: t.repayments.byMethod.cash,
          cashRefundsXof: t.refunds.cashXof,
          authorizedInXof: t.movements.inXof,
          authorizedOutXof: t.movements.outXof,
          depositsXof: t.movements.depositsXof,
        });
        const closingExpected =
          r.closing_expected_xof === null ? null : Number(r.closing_expected_xof);
        const counted = r.closing_counted_xof === null ? null : Number(r.closing_counted_xof);
        return {
          id: r.id,
          drawerId: r.drawer_id,
          drawerName: r.drawer_name,
          userId: r.user_id,
          userName: r.user_name,
          deviceId: r.device_id,
          deviceName: r.device_name,
          status: r.status,
          openedAt: r.opened_at.toISOString(),
          openingFloatXof: float,
          openingCount: r.opening_count,
          closedAt: r.closed_at?.toISOString() ?? null,
          closingCountedXof: counted,
          closingCount: r.closing_count,
          closingExpectedXof: closingExpected,
          closingGapXof:
            counted === null || closingExpected === null ? null : cashGap(counted, closingExpected),
          closingNote: r.closing_note,
          closingElectronic:
            r.closing_electronic && r.closing_electronic_expected
              ? {
                  declared: r.closing_electronic,
                  expected: r.closing_electronic_expected,
                  gaps: electronicGaps(r.closing_electronic, r.closing_electronic_expected),
                }
              : null,
          totals: { ...t, expectedCashXof: closingExpected ?? expectedNow },
        };
      });
  }

  /** Ventes de chaque session, par moyen de paiement. */
  private async totals(
    client: PoolClient,
    ids: string[],
  ): Promise<Map<string, Omit<CashTotals, 'expectedCashXof'>>> {
    const empty = () => ({
      saleCount: 0,
      salesTotalXof: 0,
      byMethod: { cash: 0, wave: 0, orange_money: 0, card: 0, credit: 0 } as Record<
        PaymentMethod,
        number
      >,
      repayments: {
        count: 0,
        totalXof: 0,
        byMethod: { cash: 0, wave: 0, orange_money: 0, card: 0 } as Record<
          SettlementMethod,
          number
        >,
      },
      refunds: { count: 0, cashXof: 0 },
      movements: emptyCashMovementTotals(),
      offlineUnrecorded: { count: 0, totalXof: 0, cashXof: 0 },
    });
    const out = new Map(ids.map((id) => [id, empty()]));
    for (const [id, o] of await offlineUnrecordedBySession(client, ids)) {
      out.get(id)!.offlineUnrecorded = o;
    }
    const { rows: sales } = await client.query<{ id: string; n: string; total: string }>(
      `SELECT cash_session_id AS id, count(*) AS n, coalesce(sum(total_xof), 0) AS total
       FROM sales WHERE cash_session_id = ANY($1::uuid[]) GROUP BY cash_session_id`,
      [ids],
    );
    for (const r of sales) {
      const t = out.get(r.id)!;
      t.saleCount = Number(r.n);
      t.salesTotalXof = Number(r.total);
    }
    const { rows: pays } = await client.query<{
      id: string;
      method: PaymentMethod;
      amount: string;
    }>(
      `SELECT s.cash_session_id AS id, p.method, sum(p.amount_xof) AS amount
       FROM sale_payments_effective p JOIN sales s ON s.id = p.sale_id
       WHERE s.cash_session_id = ANY($1::uuid[])
       GROUP BY s.cash_session_id, p.method`,
      [ids],
    );
    for (const r of pays) out.get(r.id)!.byMethod[r.method] = Number(r.amount);
    const { rows: repaid } = await client.query<{
      id: string;
      method: SettlementMethod;
      n: string;
      amount: string;
    }>(
      `SELECT cash_session_id AS id, method, count(*) AS n, sum(amount_xof) AS amount
       FROM customer_credit_entries
       WHERE kind = 'repayment' AND cash_session_id = ANY($1::uuid[])
       GROUP BY cash_session_id, method`,
      [ids],
    );
    for (const r of repaid) {
      const t = out.get(r.id)!.repayments;
      t.count += Number(r.n);
      t.totalXof += Number(r.amount);
      t.byMethod[r.method] = Number(r.amount);
    }
    const { rows: refunded } = await client.query<{ id: string; n: string; amount: string }>(
      `SELECT rv.cash_session_id AS id, count(*) AS n, sum(f.amount_xof) AS amount
       FROM sale_reversals rv JOIN sale_reversal_refunds f ON f.reversal_id = rv.id
       WHERE f.method = 'cash' AND rv.cash_session_id = ANY($1::uuid[])
       GROUP BY rv.cash_session_id`,
      [ids],
    );
    for (const r of refunded) {
      out.get(r.id)!.refunds = { count: Number(r.n), cashXof: Number(r.amount) };
    }
    const { rows: moved } = await client.query<{
      id: string;
      kind: 'in' | 'out' | 'deposit';
      n: string;
      amount: string;
    }>(
      `SELECT cash_session_id AS id, kind, count(*) AS n, sum(amount_xof) AS amount
       FROM cash_movements WHERE cash_session_id = ANY($1::uuid[])
       GROUP BY cash_session_id, kind`,
      [ids],
    );
    for (const r of moved) {
      const m = out.get(r.id)!.movements;
      m.count += Number(r.n);
      const amount = Number(r.amount);
      if (r.kind === 'in') m.inXof = amount;
      else if (r.kind === 'out') m.outXof = amount;
      else m.depositsXof = amount;
    }
    return out;
  }
}
