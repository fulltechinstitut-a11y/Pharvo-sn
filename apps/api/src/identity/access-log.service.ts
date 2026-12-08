import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service';

export interface AccessLogEntry {
  event: string;
  userId?: string | null;
  deviceId?: string | null;
  sessionId?: string | null;
  ip?: string | null;
  detail?: Record<string, unknown>;
}

export interface AccessLogRow {
  id: number;
  at: string;
  event: string;
  userId: string | null;
  deviceId: string | null;
  sessionId: string | null;
  ip: string | null;
  detail: Record<string, unknown>;
}

/** Journal des accès (connexions, échecs, révocations, refus) — append-only. */
@Injectable()
export class AccessLogService {
  constructor(private readonly db: DatabaseService) {}

  async recordWith(client: PoolClient, tenantId: string, e: AccessLogEntry): Promise<void> {
    await client.query(
      `INSERT INTO access_log (tenant_id, event, user_id, device_id, session_id, ip, detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        tenantId,
        e.event,
        e.userId ?? null,
        e.deviceId ?? null,
        e.sessionId ?? null,
        e.ip ?? null,
        JSON.stringify(e.detail ?? {}),
      ],
    );
  }

  /** Enregistre dans sa propre transaction (utile juste avant de lever une erreur). */
  async record(tenantId: string, e: AccessLogEntry): Promise<void> {
    await this.db.withTenant(tenantId, (client) => this.recordWith(client, tenantId, e));
  }

  async list(tenantId: string, limit: number): Promise<AccessLogRow[]> {
    return this.db.withTenant(tenantId, async (client) => {
      const { rows } = await client.query<{
        id: string;
        at: Date;
        event: string;
        user_id: string | null;
        device_id: string | null;
        session_id: string | null;
        ip: string | null;
        detail: Record<string, unknown>;
      }>(
        `SELECT id, at, event, user_id, device_id, session_id, ip, detail
         FROM access_log ORDER BY id DESC LIMIT $1`,
        [limit],
      );
      return rows.map((r) => ({
        id: Number(r.id),
        at: r.at.toISOString(),
        event: r.event,
        userId: r.user_id,
        deviceId: r.device_id,
        sessionId: r.session_id,
        ip: r.ip,
        detail: r.detail,
      }));
    });
  }
}
