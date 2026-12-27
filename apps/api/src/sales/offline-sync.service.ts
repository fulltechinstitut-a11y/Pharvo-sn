import { Injectable } from '@nestjs/common';
import type { OfflineSaleInput, OfflineSyncResult } from '@pharvo/domain';
import { PermissionsService } from '../access/permissions.service';
import { AppError, StockConflictError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { AccessLogService } from '../identity/access-log.service';
import { AuthService } from '../identity/auth.service';
import type { AuthContext, RequestMeta } from '../identity/auth.types';
import { SalesService } from './sales.service';

/** Aucune session de personne : la vente hors-ligne est envoyée par le poste lui-même. */
export const OFFLINE_SESSION_ID = '00000000-0000-0000-0000-000000000000';

/**
 * Synchronisation des ventes faites hors-ligne (PRD Epic H ; ADR-0023). Le poste enregistré
 * envoie chaque vente au nom de la personne qui l'a faite ; le serveur vérifie le compte, son
 * droit de vendre et sa caisse ouverte sur ce poste, puis enregistre la vente comme au comptoir.
 * Un renvoi ne crée jamais de doublon. Une vente qui ne passe plus est gardée en « conflit »
 * (stock insuffisant) ou « rejetée » (autre raison), pour une décision humaine.
 */
@Injectable()
export class OfflineSyncService {
  constructor(
    private readonly db: DatabaseService,
    private readonly auth: AuthService,
    private readonly perms: PermissionsService,
    private readonly accessLog: AccessLogService,
    private readonly sales: SalesService,
  ) {}

  async pushSale(
    deviceId: string,
    deviceSecret: string,
    input: OfflineSaleInput,
    meta: RequestMeta,
  ): Promise<OfflineSyncResult> {
    const device = await this.auth.authenticatePosDevice(deviceId, deviceSecret, meta);
    const saleId = input.sale.clientSaleId;

    // Déjà traitée : même réponse qu'au premier envoi.
    const known = await this.db.withTenant(device.tenantId, async (client) => {
      const sale = await client.query<{ sale_no: number; created_by: string }>(
        'SELECT sale_no, created_by FROM sales WHERE id = $1',
        [saleId],
      );
      const issue = await client.query<{
        status: 'conflict' | 'rejected';
        code: string;
        message: string;
        user_id: string;
        decision: 'recorded' | 'rejected' | null;
        reason: string | null;
      }>(
        `SELECT i.status, i.code, i.message, i.user_id, d.decision, d.reason
         FROM offline_sale_issues i LEFT JOIN offline_sale_decisions d ON d.issue_id = i.id
         WHERE i.id = $1`,
        [saleId],
      );
      return { sale: sale.rows[0], issue: issue.rows[0] };
    });
    if (known.sale && known.sale.created_by === input.userId) {
      return { status: 'confirmed', saleId, saleNo: Number(known.sale.sale_no) };
    }
    if (known.issue && known.issue.user_id === input.userId) {
      // Rejetée au back-office (ADR-0024) : le poste affiche le motif.
      if (known.issue.decision === 'rejected') {
        return {
          status: 'rejected',
          saleId,
          code: 'rejected_by_back_office',
          message: `Rejetée au back-office : ${known.issue.reason ?? ''}`.trim(),
        };
      }
      return {
        status: known.issue.status,
        saleId,
        code: known.issue.code,
        message: known.issue.message,
      };
    }

    const user = await this.db.withTenant(device.tenantId, async (client) => {
      const { rows } = await client.query<{
        id: string;
        is_owner: boolean;
        status: string;
        mfa_enabled_at: Date | null;
      }>('SELECT id, is_owner, status, mfa_enabled_at FROM users WHERE id = $1', [input.userId]);
      return rows[0] ?? null;
    });
    if (!user) {
      return this.keep(
        device,
        input,
        'rejected',
        'unknown_user',
        'Compte inconnu dans cette officine',
      );
    }
    const auth: AuthContext = {
      tenantId: device.tenantId,
      userId: user.id,
      sessionId: OFFLINE_SESSION_ID,
      deviceId: device.id,
      isOwner: user.is_owner,
      mfaVerified: true,
      mfaEnrolled: user.mfa_enabled_at !== null,
      passwordChangeRequired: false,
    };
    if (user.status !== 'active') {
      return this.keep(
        device,
        input,
        'rejected',
        'user_inactive',
        'Compte désactivé depuis la vente',
      );
    }
    const decision = await this.perms.check(auth, 'sales', 'create');
    if (!decision.allowed) {
      await this.accessLog.record(device.tenantId, {
        event: 'access.denied',
        userId: user.id,
        deviceId: device.id,
        ip: meta.ip,
        detail: { module: 'sales', action: 'create', reason: decision.reason, offline: true },
      });
      return this.keep(
        device,
        input,
        'rejected',
        'forbidden',
        'Cette personne n’a plus le droit de vendre sur ce poste',
      );
    }

    try {
      const sale = await this.sales.create(auth, input.sale, { at: input.clientCreatedAt });
      return { status: 'confirmed', saleId, saleNo: sale.saleNo };
    } catch (err) {
      if (err instanceof StockConflictError) {
        return this.keep(device, input, 'conflict', err.code, err.message);
      }
      if (err instanceof AppError && err.status < 500) {
        return this.keep(device, input, 'rejected', err.code, err.message);
      }
      // Erreur passagère : le poste garde la vente et réessaiera.
      throw err;
    }
  }

  /** Garde la vente qui n'a pas pu être enregistrée, pour une décision humaine. */
  private async keep(
    device: { id: string; tenantId: string },
    input: OfflineSaleInput,
    status: 'conflict' | 'rejected',
    code: string,
    message: string,
  ): Promise<OfflineSyncResult> {
    const saleId = input.sale.clientSaleId;
    await this.db.withTenant(device.tenantId, (client) =>
      client.query(
        `INSERT INTO offline_sale_issues (id, tenant_id, device_id, user_id, status, code, message,
           payload, client_created_at)
         SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9
         WHERE EXISTS (SELECT 1 FROM users WHERE id = $4)
         ON CONFLICT (id) DO NOTHING`,
        [
          saleId,
          device.tenantId,
          device.id,
          input.userId,
          status,
          code.slice(0, 60),
          message.slice(0, 500),
          JSON.stringify(input.sale),
          input.clientCreatedAt,
        ],
      ),
    );
    return { status, saleId, code, message };
  }
}
