import { Injectable } from '@nestjs/common';
import {
  anomalyReason,
  canResolveAnomaly,
  opensAnomaly,
  type AnomalyEventKind,
  type AnomalyStatus,
  type ElectronicAmounts,
} from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { ConflictError, ForbiddenError, NotFoundError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { AccessLogService } from '../identity/access-log.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';

export interface AnomalyEventView {
  id: string;
  kind: AnomalyEventKind;
  note: string;
  userId: string;
  userName: string;
  createdAt: string;
}

export interface AnomalyView {
  id: string;
  status: AnomalyStatus;
  reason: string;
  createdAt: string;
  cashSessionId: string;
  handoverId: string | null;
  drawerName: string;
  responsibleUserId: string;
  responsibleUserName: string;
  incomingUserId: string | null;
  incomingUserName: string | null;
  expectedXof: number;
  countedXof: number;
  gapXof: number;
  reserved: boolean;
  countDifferenceXof: number;
  /** Écarts sur les paiements électroniques (déclaré − attendu), moyens en écart seulement. */
  electronicGaps: Partial<ElectronicAmounts> | null;
  initialNote: string | null;
  events: AnomalyEventView[];
  resolvedAt: string | null;
}

/** Données d'une fin de session, pour ouvrir l'anomalie dans la même transaction. */
export interface SessionEnd {
  operationId: string;
  tenantId: string;
  cashSessionId: string;
  drawerId: string;
  responsibleUserId: string;
  expectedXof: number;
  countedXof: number;
  gapXof: number;
  electronicGaps?: Partial<ElectronicAmounts> | null;
  note: string | null;
  handover?: {
    id: string;
    incomingUserId: string;
    reserved: boolean;
    countDifferenceXof: number;
  };
  at?: Date;
}

/**
 * Ouvre l'anomalie d'une fin de session si besoin (écart non nul ou réserve). Appelée dans la
 * transaction de la fermeture ou de la passation : pas de fin de session sans son anomalie.
 */
export async function openAnomalyIfNeeded(client: PoolClient, end: SessionEnd): Promise<boolean> {
  const reserved = end.handover?.reserved ?? false;
  const electronicGaps = end.electronicGaps ?? null;
  if (!opensAnomaly(end.gapXof, reserved, electronicGaps)) return false;
  await client.query(
    `INSERT INTO cash_anomalies (id, tenant_id, cash_session_id, handover_id, drawer_id,
       responsible_user_id, incoming_user_id, expected_xof, counted_xof, gap_xof, reserved,
       count_difference_xof, initial_note, created_at, electronic_gaps)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, coalesce($14, now()), $15)`,
    [
      end.operationId,
      end.tenantId,
      end.cashSessionId,
      end.handover?.id ?? null,
      end.drawerId,
      end.responsibleUserId,
      end.handover?.incomingUserId ?? null,
      end.expectedXof,
      end.countedXof,
      end.gapXof,
      reserved,
      end.handover?.countDifferenceXof ?? 0,
      end.note?.trim() || null,
      end.at ?? null,
      electronicGaps ? JSON.stringify(electronicGaps) : null,
    ],
  );
  return true;
}

interface AnomalyRow {
  id: string;
  created_at: Date;
  cash_session_id: string;
  handover_id: string | null;
  drawer_name: string;
  responsible_user_id: string;
  responsible_user_name: string;
  incoming_user_id: string | null;
  incoming_user_name: string | null;
  expected_xof: string;
  counted_xof: string;
  gap_xof: string;
  reserved: boolean;
  count_difference_xof: string;
  electronic_gaps: Partial<ElectronicAmounts> | null;
  initial_note: string | null;
}

interface EventRow {
  id: string;
  anomaly_id: string;
  kind: AnomalyEventKind;
  note: string;
  user_id: string;
  user_name: string;
  created_at: Date;
}

const ANOMALY_SELECT = `
  SELECT a.*, d.name AS drawer_name, ru.full_name AS responsible_user_name,
         iu.full_name AS incoming_user_name
  FROM cash_anomalies a
  JOIN cash_drawers d ON d.id = a.drawer_id
  JOIN users ru ON ru.id = a.responsible_user_id
  LEFT JOIN users iu ON iu.id = a.incoming_user_id`;

const RESOLVED = `EXISTS (SELECT 1 FROM cash_anomaly_events e
  WHERE e.anomaly_id = a.id AND e.kind = 'resolution')`;

/**
 * Suivi des écarts de caisse (S8, ADR-0014) : liste, justification par le responsable,
 * conclusion par une personne habilitée qui n'est pas concernée.
 */
@Injectable()
export class AnomalyService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
    private readonly accessLog: AccessLogService,
  ) {}

  async list(
    auth: AuthContext,
    opts: { status?: AnomalyStatus; onlyMine: boolean; limit: number },
  ): Promise<AnomalyView[]> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const where: string[] = [];
      const params: unknown[] = [opts.limit];
      if (opts.status === 'open') where.push(`NOT ${RESOLVED}`);
      if (opts.status === 'resolved') where.push(RESOLVED);
      if (opts.onlyMine) {
        params.push(auth.userId);
        where.push(`(a.responsible_user_id = $2 OR a.incoming_user_id = $2)`);
      }
      const { rows } = await client.query<AnomalyRow>(
        `${ANOMALY_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY ${RESOLVED}, a.created_at DESC LIMIT $1`,
        params,
      );
      return this.views(client, rows);
    });
  }

  /** Nombre d'anomalies à traiter (rapport de journée). */
  async countOpenWith(client: PoolClient): Promise<{ count: number; gapXof: number }> {
    const { rows } = await client.query<{ n: string; gap: string }>(
      `SELECT count(*) AS n, coalesce(sum(a.gap_xof), 0) AS gap FROM cash_anomalies a
       WHERE NOT ${RESOLVED}`,
    );
    return { count: Number(rows[0]!.n), gapXof: Number(rows[0]!.gap) };
  }

  async get(auth: AuthContext, id: string): Promise<AnomalyView | null> {
    return this.db.withTenant(auth.tenantId, (client) => this.loadOne(client, id));
  }

  /** Justification : seulement la personne responsable de la session, tant que c'est ouvert. */
  async justify(auth: AuthContext, id: string, note: string): Promise<AnomalyView> {
    await this.db.withTenant(auth.tenantId, async (client) => {
      const a = await this.lock(client, id);
      if (a.responsible_user_id !== auth.userId) {
        throw new ForbiddenError('Seule la personne responsable de la session peut justifier');
      }
      await this.addEvent(client, auth, a.id, 'justification', note);
    });
    return (await this.get(auth, id))!;
  }

  /** Conclusion : droit de valider, et ne pas être concerné (sauf titulaire). */
  async resolve(
    auth: AuthContext,
    id: string,
    note: string,
    mayValidate: boolean,
  ): Promise<AnomalyView> {
    const outcome = await this.db.withTenant(
      auth.tenantId,
      async (client): Promise<{ ok: true } | { ok: false; error: Error }> => {
        const a = await this.lock(client, id);
        const decision = canResolveAnomaly(
          { userId: auth.userId, isOwner: auth.isOwner, mayValidate },
          { responsibleUserId: a.responsible_user_id, incomingUserId: a.incoming_user_id },
        );
        if (!decision.ok) {
          await this.accessLog.recordWith(client, auth.tenantId, {
            event: 'cash.anomaly_resolve_refused',
            userId: auth.userId,
            deviceId: auth.deviceId,
            sessionId: auth.sessionId,
            detail: { anomalyId: id, reason: decision.reason },
          });
          return {
            ok: false,
            error: new ForbiddenError(
              decision.reason === 'self'
                ? 'Cette anomalie vous concerne : une autre personne habilitée doit la clore'
                : "Vous n'avez pas le droit de clore une anomalie (Session de caisse — Valider)",
            ),
          };
        }
        await this.addEvent(client, auth, a.id, 'resolution', note);
        return { ok: true };
      },
    );
    if (!outcome.ok) throw outcome.error;
    return (await this.get(auth, id))!;
  }

  private async lock(
    client: PoolClient,
    id: string,
  ): Promise<{ id: string; responsible_user_id: string; incoming_user_id: string | null }> {
    const { rows } = await client.query<{
      id: string;
      responsible_user_id: string;
      incoming_user_id: string | null;
      cash_session_id: string;
    }>(
      `SELECT id, responsible_user_id, incoming_user_id, cash_session_id
       FROM cash_anomalies WHERE id = $1`,
      [id],
    );
    const a = rows[0];
    if (!a) throw new NotFoundError('Anomalie introuvable');
    // Verrou par anomalie : deux conclusions simultanées ne passent pas toutes les deux.
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `anomaly:${a.id}`,
    ]);
    const done = await client.query(
      `SELECT 1 FROM cash_anomaly_events WHERE anomaly_id = $1 AND kind = 'resolution'`,
      [a.id],
    );
    if (done.rowCount) throw new ConflictError('Cette anomalie est déjà close');
    return a;
  }

  private async addEvent(
    client: PoolClient,
    auth: AuthContext,
    anomalyId: string,
    kind: AnomalyEventKind,
    note: string,
  ): Promise<void> {
    const { rows } = await client.query<{ cash_session_id: string }>(
      `SELECT cash_session_id FROM cash_anomalies WHERE id = $1`,
      [anomalyId],
    );
    const op = {
      ...governanceOp(
        auth,
        kind === 'resolution' ? 'cash.anomaly.resolve' : 'cash.anomaly.justify',
        { anomalyId, note },
        note,
      ),
      linkedOperationId: anomalyId,
      cashSessionId: rows[0]!.cash_session_id,
    };
    await this.journal.appendWith(client, auth.tenantId, op);
    await client.query(
      `INSERT INTO cash_anomaly_events (id, tenant_id, anomaly_id, kind, note, user_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [op.id, auth.tenantId, anomalyId, kind, note, auth.userId],
    );
  }

  private async loadOne(client: PoolClient, id: string): Promise<AnomalyView | null> {
    const { rows } = await client.query<AnomalyRow>(`${ANOMALY_SELECT} WHERE a.id = $1`, [id]);
    return (await this.views(client, rows))[0] ?? null;
  }

  private async views(client: PoolClient, rows: AnomalyRow[]): Promise<AnomalyView[]> {
    if (rows.length === 0) return [];
    const { rows: ev } = await client.query<EventRow>(
      `SELECT e.*, u.full_name AS user_name FROM cash_anomaly_events e
       JOIN users u ON u.id = e.user_id
       WHERE e.anomaly_id = ANY($1::uuid[]) ORDER BY e.created_at, e.id`,
      [rows.map((r) => r.id)],
    );
    return rows.map((r) => {
      const events = ev
        .filter((e) => e.anomaly_id === r.id)
        .map((e) => ({
          id: e.id,
          kind: e.kind,
          note: e.note,
          userId: e.user_id,
          userName: e.user_name,
          createdAt: e.created_at.toISOString(),
        }));
      const resolution = events.find((e) => e.kind === 'resolution');
      const gap = Number(r.gap_xof);
      return {
        id: r.id,
        status: resolution ? 'resolved' : 'open',
        reason: anomalyReason(gap, r.reserved, r.electronic_gaps),
        createdAt: r.created_at.toISOString(),
        cashSessionId: r.cash_session_id,
        handoverId: r.handover_id,
        drawerName: r.drawer_name,
        responsibleUserId: r.responsible_user_id,
        responsibleUserName: r.responsible_user_name,
        incomingUserId: r.incoming_user_id,
        incomingUserName: r.incoming_user_name,
        expectedXof: Number(r.expected_xof),
        countedXof: Number(r.counted_xof),
        gapXof: gap,
        reserved: r.reserved,
        countDifferenceXof: Number(r.count_difference_xof),
        electronicGaps: r.electronic_gaps,
        initialNote: r.initial_note,
        events,
        resolvedAt: resolution?.createdAt ?? null,
      };
    });
  }
}
