import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { JournalService } from '../journal/journal.service';
import { AccessLogService } from './access-log.service';
import type { AuthContext } from './auth.types';
import type { PermissionScope } from '@pharvo/domain';
import { ForbiddenError } from '../common/errors';
import { governanceOp, revokeUserSessions } from './governance';
import { assertPasswordPolicy, assertPinPolicy, hashSecret } from './secrets';

export type UserStatus = 'active' | 'suspended' | 'disabled';

export interface UserView {
  id: string;
  fullName: string;
  login: string;
  isOwner: boolean;
  status: UserStatus;
  hasPin: boolean;
  mfaEnabled: boolean;
  createdAt: string;
}

export interface CreateUserInput {
  fullName: string;
  login: string;
  password: string;
  pin?: string | undefined;
  isOwner?: boolean | undefined;
  /**
   * Personne qui a elle-même choisi ce mot de passe et prouvé cette adresse par un lien
   * (activation) : le mot de passe n'est pas provisoire.
   */
  verified?: { firstName: string; lastName: string; email: string } | undefined;
  /** Identifiant imposé (amorçage uniquement). */
  id?: string | undefined;
}

interface UserRow {
  id: string;
  full_name: string;
  login: string;
  is_owner: boolean;
  status: UserStatus;
  pin_hash: string | null;
  mfa_enabled_at: Date | null;
  created_at: Date;
}

function toView(r: UserRow): UserView {
  return {
    id: r.id,
    fullName: r.full_name,
    login: r.login,
    isOwner: r.is_owner,
    status: r.status,
    hasPin: r.pin_hash !== null,
    mfaEnabled: r.mfa_enabled_at !== null,
    createdAt: r.created_at.toISOString(),
  };
}

const TRANSITIONS: Record<
  'suspend' | 'reactivate' | 'disable',
  { from: UserStatus[]; to: UserStatus }
> = {
  suspend: { from: ['active'], to: 'suspended' },
  reactivate: { from: ['suspended', 'disabled'], to: 'active' },
  disable: { from: ['active', 'suspended'], to: 'disabled' },
};

/**
 * Comptes nominatifs (PRD Epic A). Aucune suppression : un compte désactivé reste consultable
 * et ses opérations restent signées de son nom. Chaque changement est écrit au journal.
 */
@Injectable()
export class UsersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
    private readonly accessLog: AccessLogService,
  ) {}

  /**
   * Portée « team » : soi-même et les membres actifs des groupes dont on est responsable ;
   * « own » : soi-même. Le contrôle de la permission est fait par l'appelant.
   */
  async list(auth: AuthContext, scope: PermissionScope = 'all'): Promise<UserView[]> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const filter =
        scope === 'all'
          ? ''
          : scope === 'own'
            ? 'WHERE u.id = $1'
            : `WHERE u.id = $1 OR EXISTS (
                SELECT 1 FROM group_memberships lead
                JOIN group_memberships m ON m.group_id = lead.group_id
                JOIN groups g ON g.id = lead.group_id AND g.status = 'active'
                WHERE lead.user_id = $1 AND lead.is_lead AND m.user_id = u.id
                  AND lead.starts_at <= $2 AND (lead.ends_at IS NULL OR lead.ends_at > $2)
                  AND m.starts_at <= $2 AND (m.ends_at IS NULL OR m.ends_at > $2))`;
      const params =
        scope === 'all'
          ? []
          : scope === 'own'
            ? [auth.userId]
            : [auth.userId, new Date(Date.now())];
      const { rows } = await client.query<UserRow>(
        `SELECT u.id, u.full_name, u.login, u.is_owner, u.status, u.pin_hash, u.mfa_enabled_at,
           u.created_at
         FROM users u ${filter} ORDER BY u.full_name`,
        params,
      );
      return rows.map(toView);
    });
  }

  async create(auth: AuthContext, input: CreateUserInput): Promise<UserView> {
    if (input.isOwner && !auth.isOwner) await this.denyOwnerOnly(auth, 'users.create_owner');
    return this.createWith(auth, input);
  }

  /** Création sans contrôle de rôle : réservée à l'amorçage d'une officine. */
  async createWith(
    actor: Pick<AuthContext, 'tenantId' | 'userId' | 'deviceId'>,
    input: CreateUserInput,
    client?: PoolClient,
  ): Promise<UserView> {
    assertPasswordPolicy(input.password);
    if (input.pin !== undefined) assertPinPolicy(input.pin);
    const login = input.login.trim().toLowerCase();
    const passwordHash = await hashSecret(input.password);
    const pinHash = input.pin === undefined ? null : await hashSecret(input.pin);

    const run = async (c: PoolClient): Promise<UserView> => {
      const { rows } = await c
        .query<UserRow>(
          `INSERT INTO users (id, tenant_id, full_name, login, password_hash, pin_hash, is_owner, created_by,
                              must_change_password, first_name, last_name, email, email_verified_at)
           VALUES (COALESCE($8::uuid, gen_random_uuid()), $1, $2, $3, $4, $5, $6, $7, $9, $10, $11,
                   $12, $13)
           RETURNING id, full_name, login, is_owner, status, pin_hash, mfa_enabled_at, created_at`,
          [
            actor.tenantId,
            input.fullName.trim(),
            login,
            passwordHash,
            pinHash,
            input.isOwner ?? false,
            actor.userId,
            input.id ?? null,
            !input.verified,
            input.verified?.firstName ?? null,
            input.verified?.lastName ?? null,
            input.verified?.email ?? null,
            input.verified ? new Date(Date.now()) : null,
          ],
        )
        .catch((err: { code?: string; constraint?: string }) => {
          if (err.code === '23505' && err.constraint === 'users_email')
            throw new ConflictError('Cette adresse e-mail est déjà utilisée par un autre compte');
          if (err.code === '23505')
            throw new ConflictError(`L'identifiant « ${login} » est déjà utilisé`);
          if (err.code === '23514')
            throw new ValidationError('Identifiant invalide (3 à 40 caractères : a-z, 0-9, . _ -)');
          throw err;
        });
      const user = toView(rows[0]!);
      await this.journal.appendWith(
        c,
        actor.tenantId,
        governanceOp(actor, 'user.created', {
          userId: user.id,
          login: user.login,
          fullName: user.fullName,
          isOwner: user.isOwner,
        }),
      );
      return user;
    };
    return client ? run(client) : this.db.withTenant(actor.tenantId, run);
  }

  suspend(auth: AuthContext, userId: string, reason: string): Promise<UserView> {
    return this.transition(auth, userId, 'suspend', reason);
  }

  reactivate(auth: AuthContext, userId: string, reason: string): Promise<UserView> {
    return this.transition(auth, userId, 'reactivate', reason);
  }

  /** Départ d'un employé : accès coupé, historique conservé sous son nom. */
  disable(auth: AuthContext, userId: string, reason: string): Promise<UserView> {
    return this.transition(auth, userId, 'disable', reason);
  }

  private async transition(
    auth: AuthContext,
    userId: string,
    action: keyof typeof TRANSITIONS,
    reason: string,
  ): Promise<UserView> {
    if (!reason.trim()) throw new ValidationError('Un motif est obligatoire');
    if (userId === auth.userId)
      throw new ValidationError('Impossible de modifier son propre statut');
    const rule = TRANSITIONS[action];

    return this.db.withTenant(auth.tenantId, async (client) => {
      const current = await this.lockUser(client, userId);
      if (current.is_owner && !auth.isOwner) await this.denyOwnerOnly(auth, `users.${action}`);
      if (!rule.from.includes(current.status)) {
        throw new ConflictError(`Transition impossible depuis le statut « ${current.status} »`);
      }
      const { rows } = await client.query<UserRow>(
        `UPDATE users SET status = $2, failed_attempts = 0, locked_until = NULL WHERE id = $1
         RETURNING id, full_name, login, is_owner, status, pin_hash, mfa_enabled_at, created_at`,
        [userId, rule.to],
      );
      const revoked =
        rule.to === 'active' ? 0 : await revokeUserSessions(client, userId, `user_${rule.to}`);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(
          auth,
          `user.${rule.to === 'active' ? 'reactivated' : rule.to}`,
          { userId, previousStatus: current.status, newStatus: rule.to },
          reason.trim(),
        ),
      );
      await this.accessLog.recordWith(client, auth.tenantId, {
        event: `user.${action}`,
        userId: auth.userId,
        deviceId: auth.deviceId,
        sessionId: auth.sessionId,
        detail: { targetUserId: userId, revokedSessions: revoked },
      });
      return toView(rows[0]!);
    });
  }

  /** Définit ou réinitialise le PIN d'un employé. */
  async setPin(auth: AuthContext, userId: string, pin: string): Promise<void> {
    assertPinPolicy(pin);
    const pinHash = await hashSecret(pin);
    await this.db.withTenant(auth.tenantId, async (client) => {
      const user = await this.lockUser(client, userId);
      if (user.is_owner) throw new ValidationError('Le titulaire ne se connecte pas par PIN');
      await client.query('UPDATE users SET pin_hash = $2 WHERE id = $1', [userId, pinHash]);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'user.pin_set', { userId }),
      );
    });
  }

  /** Seul un titulaire agit sur un compte titulaire ; le refus est journalisé à part. */
  private async denyOwnerOnly(auth: AuthContext, action: string): Promise<never> {
    await this.accessLog.record(auth.tenantId, {
      event: 'access.denied',
      userId: auth.userId,
      deviceId: auth.deviceId,
      sessionId: auth.sessionId,
      detail: { action, reason: 'owner_only' },
    });
    throw new ForbiddenError('Action réservée au titulaire de l’officine');
  }

  private async lockUser(client: PoolClient, userId: string): Promise<UserRow> {
    const { rows } = await client.query<UserRow>(
      `SELECT id, full_name, login, is_owner, status, pin_hash, mfa_enabled_at, created_at
       FROM users WHERE id = $1 FOR UPDATE`,
      [userId],
    );
    if (!rows[0]) throw new NotFoundError('Utilisateur introuvable');
    return rows[0];
  }
}
