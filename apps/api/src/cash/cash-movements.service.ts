import { Injectable } from '@nestjs/common';
import {
  cashMovementSettingsOf,
  isCashOutflow,
  type CashMovementInput,
  type CashMovementKind,
  type CashMovementSettings,
  evaluatePermission,
} from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { now, PermissionsService } from '../access/permissions.service';
import {
  ApprovalRequiredError,
  ConflictError,
  ForbiddenError,
  ValidationError,
} from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { AccessLogService } from '../identity/access-log.service';
import { AuthService } from '../identity/auth.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';
import { CashService } from './cash.service';
import { requireOpenCashSession } from './open-session';

export interface CashMovementView {
  id: string;
  cashSessionId: string;
  drawerName: string;
  kind: CashMovementKind;
  amountXof: number;
  reason: string;
  comment: string | null;
  createdById: string;
  createdByName: string;
  approvedByName: string | null;
  deviceName: string;
  createdAt: string;
}

type Outcome<T> = { ok: true; value: T } | { ok: false; error: Error };

const SELECT = `
  SELECT m.id, m.cash_session_id, d.name AS drawer_name, m.kind, m.amount_xof, m.reason,
         m.comment, m.created_by, u.full_name AS created_by_name, a.full_name AS approved_by_name,
         dv.name AS device_name, m.created_at
  FROM cash_movements m
  JOIN cash_sessions s ON s.id = m.cash_session_id
  JOIN cash_drawers d ON d.id = s.drawer_id
  JOIN devices dv ON dv.id = s.device_id
  JOIN users u ON u.id = m.created_by
  LEFT JOIN users a ON a.id = m.approved_by`;

interface Row {
  id: string;
  cash_session_id: string;
  drawer_name: string;
  kind: CashMovementKind;
  amount_xof: string;
  reason: string;
  comment: string | null;
  created_by: string;
  created_by_name: string;
  approved_by_name: string | null;
  device_name: string;
  created_at: Date;
}

const view = (r: Row): CashMovementView => ({
  id: r.id,
  cashSessionId: r.cash_session_id,
  drawerName: r.drawer_name,
  kind: r.kind,
  amountXof: Number(r.amount_xof),
  reason: r.reason,
  comment: r.comment,
  createdById: r.created_by,
  createdByName: r.created_by_name,
  approvedByName: r.approved_by_name,
  deviceName: r.device_name,
  createdAt: r.created_at.toISOString(),
});

/**
 * Entrées, sorties et dépôts de caisse (PRD Epic E, B-04 ; ADR-0020). Un mouvement appartient à
 * la session ouverte de son auteur, sur ce poste, et entre dans le fonds théorique. Au-delà du
 * seuil, une sortie ou un dépôt est validé sur place par une autre personne habilitée
 * (cash_movement:validate), identifiée par son code. Chaque refus est journalisé.
 */
@Injectable()
export class CashMovementsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
    private readonly perms: PermissionsService,
    private readonly auth: AuthService,
    private readonly accessLog: AccessLogService,
    private readonly cash: CashService,
  ) {}

  // --- Réglages ------------------------------------------------------------------------------

  async settings(auth: AuthContext): Promise<CashMovementSettings> {
    return this.db.withTenant(auth.tenantId, (client) => this.settingsWith(client));
  }

  private async settingsWith(client: PoolClient): Promise<CashMovementSettings> {
    const { rows } = await client.query<{ cash_movement_settings: unknown }>(
      'SELECT cash_movement_settings FROM tenant_settings',
    );
    return cashMovementSettingsOf(rows[0]?.cash_movement_settings);
  }

  async updateSettings(
    auth: AuthContext,
    input: CashMovementSettings,
  ): Promise<CashMovementSettings> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const before = await this.settingsWith(client);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'settings.cash_movements.update', { before, after: input }),
      );
      await client.query(
        `INSERT INTO tenant_settings (tenant_id, cash_movement_settings, updated_at, updated_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id) DO UPDATE
           SET cash_movement_settings = $2, updated_at = $3, updated_by = $4`,
        [auth.tenantId, JSON.stringify(input), now(), auth.userId],
      );
      return input;
    });
  }

  // --- Mouvement -----------------------------------------------------------------------------

  async create(auth: AuthContext, input: CashMovementInput): Promise<CashMovementView> {
    const outcome = await this.db.withTenant(
      auth.tenantId,
      async (client): Promise<Outcome<string>> => {
        const already = await client.query<{ created_by: string }>(
          'SELECT created_by FROM cash_movements WHERE id = $1',
          [input.clientMovementId],
        );
        if (already.rowCount) {
          if (already.rows[0]!.created_by !== auth.userId) {
            throw new ConflictError('Identifiant de mouvement déjà utilisé');
          }
          return { ok: true, value: input.clientMovementId };
        }
        const sessionId = await requireOpenCashSession(
          client,
          auth,
          'Ouvrez votre caisse avant une entrée ou une sortie',
          true,
        );
        const settings = await this.settingsWith(client);
        if (!settings.reasons[input.kind].includes(input.reason)) {
          throw new ValidationError('Motif inconnu : choisissez-en un dans la liste');
        }

        const decision = await this.perms.check(auth, 'cash_movement', 'create', {
          amountXof: input.amountXof,
          defaultSecondApprovalAboveXof: settings.outAboveXof,
        });
        if (!decision.allowed) {
          await this.accessLog.recordWith(client, auth.tenantId, {
            event: 'access.denied',
            userId: auth.userId,
            deviceId: auth.deviceId,
            sessionId: auth.sessionId,
            detail: {
              module: 'cash_movement',
              reason: decision.reason,
              amountXof: input.amountXof,
            },
          });
          return {
            ok: false,
            error: new ForbiddenError(
              decision.reason === 'amount_exceeded'
                ? 'Montant au-delà de ce que votre rôle permet'
                : 'Vous n’avez pas le droit de faire une entrée ou une sortie de caisse',
            ),
          };
        }

        if (isCashOutflow(input.kind)) {
          const [session] = await this.cash.load(client, [sessionId]);
          const available = session!.totals.expectedCashXof;
          if (input.amountXof > available) {
            throw new ValidationError(
              `Il n’y a que ${available} F d’espèces attendus dans la caisse`,
            );
          }
        }

        // Le titulaire n'est pas soumis au seuil ; le seuil du rôle prime sur celui de l'officine.
        let approvedBy: string | null = null;
        if (!auth.isOwner && isCashOutflow(input.kind) && decision.requiresSecondApproval) {
          const result = await this.approver(client, auth, input);
          if (!result.ok) return result;
          approvedBy = result.value;
        }

        const op = {
          ...governanceOp(
            auth,
            'cash.movement',
            {
              kind: input.kind,
              comment: input.comment ?? null,
              approvedBy,
            },
            input.reason,
          ),
          id: input.clientMovementId,
          cashSessionId: sessionId,
          amountXof: input.kind === 'in' ? input.amountXof : -input.amountXof,
        };
        await this.journal.appendWith(client, auth.tenantId, op);
        await client.query(
          `INSERT INTO cash_movements (id, tenant_id, cash_session_id, kind, amount_xof, reason,
             comment, created_by, approved_by, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            op.id,
            auth.tenantId,
            sessionId,
            input.kind,
            input.amountXof,
            input.reason,
            input.comment ?? null,
            auth.userId,
            approvedBy,
            now(),
          ],
        );
        return { ok: true, value: op.id };
      },
    );
    if (!outcome.ok) throw outcome.error;
    const [created] = await this.list(auth, { id: outcome.value });
    return created!;
  }

  /** Seconde validation sur place : une autre personne, habilitée pour ce montant. */
  private async approver(
    client: PoolClient,
    auth: AuthContext,
    input: CashMovementInput,
  ): Promise<Outcome<string>> {
    const approver = input.approver;
    if (!approver) {
      throw new ApprovalRequiredError(
        `${input.kind === 'deposit' ? 'Dépôt' : 'Sortie'} de ${input.amountXof} F au-delà du seuil : une autre personne habilitée doit valider`,
        'cash_movement_approval_required',
      );
    }
    const refuse = async (reason: string, message: string): Promise<Outcome<string>> => {
      await this.accessLog.recordWith(client, auth.tenantId, {
        event: 'cash.movement_refused',
        userId: auth.userId,
        deviceId: auth.deviceId,
        sessionId: auth.sessionId,
        detail: { approverLogin: approver.login, reason, amountXof: input.amountXof },
      });
      return { ok: false, error: new ForbiddenError(message) };
    };
    const check = await this.auth.verifyCosignerWith(client, approver.login, approver.secret);
    if (!check.ok) {
      return refuse(
        check.reason,
        check.reason === 'locked'
          ? 'Compte de la personne qui valide verrouillé temporairement'
          : 'Identifiant ou code de la personne qui valide incorrect',
      );
    }
    if (check.userId === auth.userId) {
      return refuse('self', 'La personne qui valide doit être une autre personne');
    }
    if (!check.isOwner) {
      const at = now();
      const eff = await this.perms.effectiveWith(
        client,
        { userId: check.userId, isOwner: false },
        at,
      );
      const allowed = evaluatePermission(eff.permissions, 'cash_movement', 'validate', {
        now: at,
        deviceId: auth.deviceId,
        activeGroupIds: eff.activeGroups.map((g) => g.id),
        amountXof: input.amountXof,
      }).allowed;
      if (!allowed) {
        return refuse('no_permission', "Ce compte n'est pas habilité à valider ce mouvement");
      }
    }
    return { ok: true, value: check.userId };
  }

  async list(
    auth: AuthContext,
    filter: { id?: string; sessionId?: string; createdBy?: string; limit?: number },
  ): Promise<CashMovementView[]> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const where: string[] = [];
      const params: unknown[] = [];
      if (filter.id) {
        params.push(filter.id);
        where.push(`m.id = $${params.length}`);
      }
      if (filter.sessionId) {
        params.push(filter.sessionId);
        where.push(`m.cash_session_id = $${params.length}`);
      }
      if (filter.createdBy) {
        params.push(filter.createdBy);
        where.push(`m.created_by = $${params.length}`);
      }
      params.push(filter.limit ?? 100);
      const { rows } = await client.query<Row>(
        `${SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY m.created_at DESC LIMIT $${params.length}`,
        params,
      );
      return rows.map(view);
    });
  }
}
