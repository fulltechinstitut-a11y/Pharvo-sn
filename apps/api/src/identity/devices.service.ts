import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { randomToken, sha256Hex } from '../common/crypto';
import { NotFoundError, ValidationError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { JournalService } from '../journal/journal.service';
import { AccessLogService } from './access-log.service';
import type { AuthContext } from './auth.types';
import { governanceOp, requireOwner } from './governance';

export type DeviceKind = 'pos' | 'backoffice';

export interface DeviceView {
  id: string;
  name: string;
  kind: DeviceKind;
  status: 'active' | 'revoked';
  createdAt: string;
}

interface DeviceRow {
  id: string;
  name: string;
  kind: DeviceKind;
  status: 'active' | 'revoked';
  created_at: Date;
}

const toView = (r: DeviceRow): DeviceView => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  status: r.status,
  createdAt: r.created_at.toISOString(),
});

/** Postes autorisés (PRD §14 « Appareils ») : seul un poste enregistré peut ouvrir une session. */
@Injectable()
export class DevicesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
    private readonly accessLog: AccessLogService,
  ) {}

  async list(auth: AuthContext): Promise<DeviceView[]> {
    await requireOwner(auth, this.accessLog, 'devices.list');
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<DeviceRow>(
        'SELECT id, name, kind, status, created_at FROM devices ORDER BY created_at',
      );
      return rows.map(toView);
    });
  }

  /** Enregistre un poste. Le secret n'est affiché qu'une fois : seule son empreinte est stockée. */
  async register(
    auth: AuthContext,
    name: string,
    kind: DeviceKind,
  ): Promise<{ device: DeviceView; secret: string }> {
    await requireOwner(auth, this.accessLog, 'devices.register');
    return this.db.withTenant(auth.tenantId, (client) =>
      this.registerWith(client, auth, name, kind),
    );
  }

  async registerWith(
    client: PoolClient,
    actor: Pick<AuthContext, 'tenantId' | 'userId' | 'deviceId'>,
    name: string,
    kind: DeviceKind,
    id?: string,
  ): Promise<{ device: DeviceView; secret: string }> {
    if (!name.trim()) throw new ValidationError('Le nom du poste est obligatoire');
    const secret = randomToken();
    const { rows } = await client.query<DeviceRow>(
      `INSERT INTO devices (id, tenant_id, name, kind, secret_hash, registered_by)
       VALUES (COALESCE($1, gen_random_uuid()), $2, $3, $4, $5, $6)
       RETURNING id, name, kind, status, created_at`,
      [id ?? null, actor.tenantId, name.trim(), kind, sha256Hex(secret), actor.userId],
    );
    const device = toView(rows[0]!);
    await this.journal.appendWith(
      client,
      actor.tenantId,
      governanceOp(actor, 'device.registered', { deviceId: device.id, name: device.name, kind }),
    );
    return { device, secret };
  }

  /** Retire un poste : toutes ses sessions sont révoquées immédiatement. */
  async revoke(auth: AuthContext, deviceId: string, reason: string): Promise<DeviceView> {
    await requireOwner(auth, this.accessLog, 'devices.revoke');
    if (!reason.trim()) throw new ValidationError('Un motif est obligatoire');
    if (deviceId === auth.deviceId)
      throw new ValidationError('Impossible de retirer le poste utilisé');
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<DeviceRow>(
        `UPDATE devices SET status = 'revoked' WHERE id = $1
         RETURNING id, name, kind, status, created_at`,
        [deviceId],
      );
      if (!rows[0]) throw new NotFoundError('Poste introuvable');
      const before = await client.query(
        `UPDATE auth_sessions SET revoked_at = now(), revoked_reason = 'device_revoked'
         WHERE device_id = $1 AND revoked_at IS NULL`,
        [deviceId],
      );
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'device.revoked', { deviceId }, reason.trim()),
      );
      await this.accessLog.recordWith(client, auth.tenantId, {
        event: 'device.revoked',
        userId: auth.userId,
        deviceId,
        sessionId: auth.sessionId,
        detail: { revokedSessions: before.rowCount ?? 0 },
      });
      return toView(rows[0]);
    });
  }
}
