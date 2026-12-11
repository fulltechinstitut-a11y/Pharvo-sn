import { Injectable } from '@nestjs/common';
import {
  ACTIONS,
  evaluatePermission,
  MODULES,
  permissionSetSchema,
  type PermissionAction,
  type PermissionDecision,
  type PermissionGrant,
  type PermissionModule,
} from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { ForbiddenError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { AccessLogService } from '../identity/access-log.service';
import type { AuthContext } from '../identity/auth.types';

export type Allowed = Extract<PermissionDecision, { allowed: true }>;

export interface ActiveGroup {
  id: string;
  name: string;
  isLead: boolean;
}

export interface EffectivePermissions {
  isOwner: boolean;
  roles: { id: string; name: string }[];
  activeGroups: ActiveGroup[];
  permissions: PermissionGrant[];
}

const OWNER_DECISION: Allowed = { allowed: true, scope: 'all', requiresSecondApproval: false };

const OWNER_GRANTS: PermissionGrant[] = MODULES.flatMap((module) =>
  ACTIONS.map((action) => ({ module, action, scope: 'all' as const, limits: {} })),
);

/** Instant courant (Date.now est simulable dans les tests). */
export const now = (): Date => new Date(Date.now());

/**
 * Contrôle d'accès côté serveur (PRD Epic B, ADR-0005).
 * Les droits sont relus en base à chaque contrôle : un rôle retiré ou modifié prend effet
 * à la requête suivante. Le titulaire dispose de tous les droits ; les autres comptes n'ont
 * que l'union de leurs rôles actifs, sous réserve des limites (poste, horaire, période,
 * groupe, montant). Tout refus est écrit au journal des accès.
 */
@Injectable()
export class PermissionsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly accessLog: AccessLogService,
  ) {}

  /** Permissions effectives de l'utilisateur à l'instant `at` (B-05). */
  async effective(auth: AuthContext, at: Date = now()): Promise<EffectivePermissions> {
    return this.db.withTenant(auth.tenantId, (client) => this.effectiveWith(client, auth, at));
  }

  async effectiveWith(
    client: PoolClient,
    auth: Pick<AuthContext, 'userId' | 'isOwner'>,
    at: Date,
  ): Promise<EffectivePermissions> {
    const groups = await client.query<{ id: string; name: string; is_lead: boolean }>(
      `SELECT g.id, g.name, bool_or(m.is_lead) AS is_lead
       FROM group_memberships m JOIN groups g ON g.id = m.group_id
       WHERE m.user_id = $1 AND g.status = 'active'
         AND m.starts_at <= $2 AND (m.ends_at IS NULL OR m.ends_at > $2)
       GROUP BY g.id, g.name ORDER BY g.name`,
      [auth.userId, at],
    );
    const activeGroups = groups.rows.map((g) => ({ id: g.id, name: g.name, isLead: g.is_lead }));
    if (auth.isOwner) {
      return { isOwner: true, roles: [], activeGroups, permissions: OWNER_GRANTS };
    }

    const roles = await client.query<{ id: string; name: string; permissions: unknown }>(
      `SELECT DISTINCT r.id, r.name, r.permissions
       FROM user_roles ur JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = $1 AND r.status = 'active'
         AND ur.starts_at <= $2 AND (ur.ends_at IS NULL OR ur.ends_at > $2)
       ORDER BY r.name`,
      [auth.userId, at],
    );
    const permissions: PermissionGrant[] = [];
    for (const role of roles.rows) {
      // Fermeture par défaut : un rôle dont le contenu est invalide n'accorde rien.
      const parsed = permissionSetSchema.safeParse(role.permissions);
      if (parsed.success) permissions.push(...parsed.data);
    }
    return {
      isOwner: false,
      roles: roles.rows.map((r) => ({ id: r.id, name: r.name })),
      activeGroups,
      permissions,
    };
  }

  /** Décision sans effet de bord. */
  async check(
    auth: AuthContext,
    module: PermissionModule,
    action: PermissionAction,
    opts: { amountXof?: number | null; defaultSecondApprovalAboveXof?: number } = {},
  ): Promise<PermissionDecision> {
    if (auth.isOwner) return OWNER_DECISION;
    const at = now();
    const eff = await this.effective(auth, at);
    return evaluatePermission(eff.permissions, module, action, {
      now: at,
      deviceId: auth.deviceId,
      activeGroupIds: eff.activeGroups.map((g) => g.id),
      amountXof: opts.amountXof ?? null,
      defaultSecondApprovalAboveXof: opts.defaultSecondApprovalAboveXof,
    });
  }

  /**
   * Exige la permission ; sinon journalise le refus et lève 403.
   * À appeler avant toute validation du corps de requête : un refus reste un refus journalisé.
   */
  async require(
    auth: AuthContext,
    module: PermissionModule,
    action: PermissionAction,
    opts: { amountXof?: number | null; defaultSecondApprovalAboveXof?: number } = {},
  ): Promise<Allowed> {
    const decision = await this.check(auth, module, action, opts);
    if (decision.allowed) return decision;
    return this.deny(auth, { module, action, reason: decision.reason });
  }

  /** Première permission accordée parmi plusieurs (ex. historique : rôles OU journal d'audit). */
  async requireAny(
    auth: AuthContext,
    options: { module: PermissionModule; action: PermissionAction }[],
  ): Promise<Allowed> {
    let reason = 'no_permission';
    for (const { module, action } of options) {
      const decision = await this.check(auth, module, action);
      if (decision.allowed) return decision;
      reason = decision.reason;
    }
    return this.deny(auth, { anyOf: options, reason });
  }

  /** Journalise un refus dans sa propre transaction, puis lève 403. */
  async deny(
    auth: AuthContext,
    detail: Record<string, unknown>,
    message = "Vous n'avez pas la permission d'effectuer cette action",
  ): Promise<never> {
    await this.accessLog.record(auth.tenantId, {
      event: 'access.denied',
      userId: auth.userId,
      deviceId: auth.deviceId,
      sessionId: auth.sessionId,
      detail,
    });
    throw new ForbiddenError(message);
  }

  /**
   * Garde anti-escalade : un compte qui n'est pas titulaire ne peut accorder (via un rôle)
   * que des actions qu'il détient lui-même à cet instant.
   */
  async assertCanGrant(
    client: PoolClient,
    auth: AuthContext,
    grants: readonly PermissionGrant[],
  ): Promise<void> {
    if (auth.isOwner) return;
    const at = now();
    const eff = await this.effectiveWith(client, auth, at);
    const ctx = {
      now: at,
      deviceId: auth.deviceId,
      activeGroupIds: eff.activeGroups.map((g) => g.id),
    };
    const missing = grants.filter(
      (g) => !evaluatePermission(eff.permissions, g.module, g.action, ctx).allowed,
    );
    if (missing.length > 0) {
      await this.deny(
        auth,
        { reason: 'privilege_escalation', missing: missing.map((g) => `${g.module}:${g.action}`) },
        'Impossible d’accorder une permission que vous ne détenez pas',
      );
    }
  }
}
