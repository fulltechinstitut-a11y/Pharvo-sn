import { Injectable } from '@nestjs/common';
import {
  permissionSetSchema,
  ROLE_TEMPLATES,
  type PermissionGrant,
  type RoleTemplate,
} from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';
import { now, PermissionsService } from './permissions.service';

export interface RoleView {
  id: string;
  templateKey: string | null;
  name: string;
  description: string | null;
  permissions: PermissionGrant[];
  version: number;
  status: 'active' | 'archived';
  activeAssignments: number;
  updatedAt: string;
}

export interface AssignmentView {
  id: string;
  userId: string;
  userFullName: string;
  roleId: string;
  roleName: string;
  startsAt: string;
  endsAt: string | null;
  createdBy: string;
  endedBy: string | null;
  endReason: string | null;
}

interface RoleRow {
  id: string;
  template_key: string | null;
  name: string;
  description: string | null;
  permissions: unknown;
  version: number;
  status: 'active' | 'archived';
  active_assignments: string;
  updated_at: Date;
}

interface AssignmentRow {
  id: string;
  user_id: string;
  full_name: string;
  role_id: string;
  role_name: string;
  starts_at: Date;
  ends_at: Date | null;
  created_by: string;
  ended_by: string | null;
  end_reason: string | null;
}

const toRole = (r: RoleRow): RoleView => ({
  id: r.id,
  templateKey: r.template_key,
  name: r.name,
  description: r.description,
  permissions: permissionSetSchema.safeParse(r.permissions).data ?? [],
  version: r.version,
  status: r.status,
  activeAssignments: Number(r.active_assignments),
  updatedAt: r.updated_at.toISOString(),
});

const toAssignment = (r: AssignmentRow): AssignmentView => ({
  id: r.id,
  userId: r.user_id,
  userFullName: r.full_name,
  roleId: r.role_id,
  roleName: r.role_name,
  startsAt: r.starts_at.toISOString(),
  endsAt: r.ends_at?.toISOString() ?? null,
  createdBy: r.created_by,
  endedBy: r.ended_by,
  endReason: r.end_reason,
});

const ROLE_SELECT = `SELECT r.id, r.template_key, r.name, r.description, r.permissions, r.version,
  r.status, r.updated_at,
  (SELECT count(*) FROM user_roles ur WHERE ur.role_id = r.id
     AND ur.starts_at <= $1 AND (ur.ends_at IS NULL OR ur.ends_at > $1)) AS active_assignments
  FROM roles r`;

const ASSIGNMENT_SELECT = `SELECT ur.id, ur.user_id, u.full_name, ur.role_id, r.name AS role_name,
  ur.starts_at, ur.ends_at, ur.created_by, ur.ended_by, ur.end_reason
  FROM user_roles ur JOIN users u ON u.id = ur.user_id JOIN roles r ON r.id = ur.role_id`;

export interface RoleInput {
  name: string;
  description?: string | null | undefined;
  templateKey?: string | undefined;
  permissions?: unknown;
}

/**
 * Rôles et attributions datées (PRD Epic B). Chaque modification de rôle est écrite au journal
 * avec son état avant / après et son motif (B-06). Aucun rôle n'est supprimé : il s'archive.
 */
@Injectable()
export class RolesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
    private readonly perms: PermissionsService,
  ) {}

  templates(): readonly RoleTemplate[] {
    return ROLE_TEMPLATES;
  }

  async list(auth: AuthContext): Promise<RoleView[]> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<RoleRow>(`${ROLE_SELECT} ORDER BY r.status, r.name`, [
        now(),
      ]);
      return rows.map(toRole);
    });
  }

  /** Crée un rôle personnalisé, éventuellement à partir d'un modèle (B-01, B-02). */
  async create(auth: AuthContext, input: RoleInput): Promise<RoleView> {
    const template = input.templateKey
      ? ROLE_TEMPLATES.find((t) => t.key === input.templateKey)
      : undefined;
    if (input.templateKey && !template) throw new ValidationError('Modèle de rôle inconnu');
    const permissions = parsePermissions(input.permissions ?? template?.grants ?? []);

    return this.db.withTenant(auth.tenantId, async (client) => {
      await this.perms.assertCanGrant(client, auth, permissions);
      return this.insertRole(client, auth, {
        name: input.name,
        description: input.description ?? template?.description ?? null,
        templateKey: template?.key ?? null,
        permissions,
      });
    });
  }

  /** Copie les rôles modèles dans une nouvelle officine (amorçage). */
  async seedTemplatesWith(
    client: PoolClient,
    actor: Pick<AuthContext, 'tenantId' | 'userId' | 'deviceId'>,
  ): Promise<void> {
    for (const t of ROLE_TEMPLATES) {
      await this.insertRole(client, actor, {
        name: t.name,
        description: t.description,
        templateKey: t.key,
        permissions: parsePermissions(t.grants),
      });
    }
  }

  /** Modifie un rôle ; l'état avant / après est historisé au journal avec le motif. */
  async update(
    auth: AuthContext,
    roleId: string,
    input: {
      name?: string | undefined;
      description?: string | null | undefined;
      permissions?: unknown;
    },
    reason: string,
  ): Promise<RoleView> {
    const permissions =
      input.permissions === undefined ? undefined : parsePermissions(input.permissions);
    return this.db.withTenant(auth.tenantId, async (client) => {
      const before = await this.lockActiveRole(client, roleId);
      if (!auth.isOwner) {
        const held = await this.holdsRole(client, auth.userId, roleId);
        if (held) {
          await this.perms.deny(
            auth,
            { reason: 'self_grant', roleId },
            'Impossible de modifier un rôle que vous détenez',
          );
        }
      }
      if (permissions) await this.perms.assertCanGrant(client, auth, permissions);
      const beforePermissions = toRole(before).permissions;
      await client
        .query(
          `UPDATE roles SET name = $2, description = $3, permissions = $4,
             version = version + 1, updated_at = now(), updated_by = $5
           WHERE id = $1`,
          [
            roleId,
            input.name?.trim() ?? before.name,
            input.description === undefined ? before.description : input.description,
            JSON.stringify(permissions ?? beforePermissions),
            auth.userId,
          ],
        )
        .catch(duplicateName);
      const after = await this.getRole(client, roleId);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(
          auth,
          'role.updated',
          {
            roleId,
            version: after.version,
            before: {
              name: before.name,
              description: before.description,
              permissions: beforePermissions,
            },
            after: {
              name: after.name,
              description: after.description,
              permissions: after.permissions,
            },
          },
          reason,
        ),
      );
      return after;
    });
  }

  /** Archive un rôle : ses attributions en cours sont clôturées, effet immédiat. */
  async archive(auth: AuthContext, roleId: string, reason: string): Promise<RoleView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      await this.lockActiveRole(client, roleId);
      if (!auth.isOwner && (await this.holdsRole(client, auth.userId, roleId))) {
        await this.perms.deny(
          auth,
          { reason: 'self_grant', roleId },
          'Impossible de modifier un rôle que vous détenez',
        );
      }
      const at = now();
      const ended = await client.query(
        `UPDATE user_roles SET ends_at = GREATEST($2::timestamptz, starts_at), ended_by = $3,
           end_reason = 'role_archived'
         WHERE role_id = $1 AND (ends_at IS NULL OR ends_at > $2)`,
        [roleId, at, auth.userId],
      );
      await client.query(
        `UPDATE roles SET status = 'archived', updated_at = now(), updated_by = $2 WHERE id = $1`,
        [roleId, auth.userId],
      );
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(
          auth,
          'role.archived',
          { roleId, endedAssignments: ended.rowCount ?? 0 },
          reason,
        ),
      );
      return this.getRole(client, roleId);
    });
  }

  async assignments(
    auth: AuthContext,
    filter: { userId?: string; roleId?: string },
  ): Promise<AssignmentView[]> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<AssignmentRow>(
        `${ASSIGNMENT_SELECT}
         WHERE ($1::uuid IS NULL OR ur.user_id = $1) AND ($2::uuid IS NULL OR ur.role_id = $2)
         ORDER BY ur.starts_at DESC`,
        [filter.userId ?? null, filter.roleId ?? null],
      );
      return rows.map(toAssignment);
    });
  }

  /** Attribue un rôle à un compte, à partir d'une date et éventuellement jusqu'à une date. */
  async assign(
    auth: AuthContext,
    roleId: string,
    input: { userId: string; startsAt?: string | undefined; endsAt?: string | null | undefined },
    reason: string | null,
  ): Promise<AssignmentView> {
    if (!auth.isOwner && input.userId === auth.userId) {
      await this.perms.deny(
        auth,
        { reason: 'self_grant', roleId },
        'Impossible de vous attribuer un rôle',
      );
    }
    const startsAt = input.startsAt ? new Date(input.startsAt) : now();
    const endsAt = input.endsAt ? new Date(input.endsAt) : null;
    if (endsAt && endsAt <= startsAt) throw new ValidationError('La fin doit suivre le début');

    return this.db.withTenant(auth.tenantId, async (client) => {
      const role = await this.lockActiveRole(client, roleId);
      await this.perms.assertCanGrant(client, auth, toRole(role).permissions);
      const user = await client.query<{ status: string; is_owner: boolean }>(
        'SELECT status, is_owner FROM users WHERE id = $1',
        [input.userId],
      );
      if (!user.rows[0]) throw new NotFoundError('Utilisateur introuvable');
      if (user.rows[0].status === 'disabled') throw new ConflictError('Compte désactivé');
      if (user.rows[0].is_owner)
        throw new ValidationError('Le titulaire dispose déjà de tous les droits');
      const overlap = await client.query(
        `SELECT 1 FROM user_roles WHERE role_id = $1 AND user_id = $2
           AND (ends_at IS NULL OR ends_at > $3) AND ($4::timestamptz IS NULL OR starts_at < $4)`,
        [roleId, input.userId, startsAt, endsAt],
      );
      if ((overlap.rowCount ?? 0) > 0)
        throw new ConflictError('Ce rôle est déjà attribué à ce compte sur cette période');

      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO user_roles (tenant_id, user_id, role_id, starts_at, ends_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [auth.tenantId, input.userId, roleId, startsAt, endsAt, auth.userId],
      );
      const assignment = await this.getAssignment(client, rows[0]!.id);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(
          auth,
          'user_role.granted',
          {
            assignmentId: assignment.id,
            userId: input.userId,
            roleId,
            roleVersion: role.version,
            startsAt: assignment.startsAt,
            endsAt: assignment.endsAt,
          },
          reason,
        ),
      );
      return assignment;
    });
  }

  /** Retire un rôle : effet à la requête suivante de l'utilisateur. */
  async revoke(auth: AuthContext, assignmentId: string, reason: string): Promise<AssignmentView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<{
        user_id: string;
        role_id: string;
        starts_at: Date;
        ends_at: Date | null;
      }>('SELECT user_id, role_id, starts_at, ends_at FROM user_roles WHERE id = $1 FOR UPDATE', [
        assignmentId,
      ]);
      const a = rows[0];
      if (!a) throw new NotFoundError('Attribution introuvable');
      if (!auth.isOwner && a.user_id === auth.userId) {
        await this.perms.deny(
          auth,
          { reason: 'self_grant', assignmentId },
          'Impossible de modifier vos propres rôles',
        );
      }
      const at = now();
      if (a.ends_at && a.ends_at <= at) throw new ConflictError('Attribution déjà terminée');
      const endsAt = a.starts_at > at ? a.starts_at : at;
      await client.query(
        'UPDATE user_roles SET ends_at = $2, ended_by = $3, end_reason = $4 WHERE id = $1',
        [assignmentId, endsAt, auth.userId, reason],
      );
      const assignment = await this.getAssignment(client, assignmentId);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(
          auth,
          'user_role.revoked',
          { assignmentId, userId: a.user_id, roleId: a.role_id, endsAt: assignment.endsAt },
          reason,
        ),
      );
      return assignment;
    });
  }

  private async insertRole(
    client: PoolClient,
    actor: Pick<AuthContext, 'tenantId' | 'userId' | 'deviceId'>,
    input: {
      name: string;
      description: string | null;
      templateKey: string | null;
      permissions: PermissionGrant[];
    },
  ): Promise<RoleView> {
    const { rows } = await client
      .query<{ id: string }>(
        `INSERT INTO roles (tenant_id, template_key, name, description, permissions, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING id`,
        [
          actor.tenantId,
          input.templateKey,
          input.name.trim(),
          input.description,
          JSON.stringify(input.permissions),
          actor.userId,
        ],
      )
      .catch(duplicateName);
    const role = await this.getRole(client, rows[0]!.id);
    await this.journal.appendWith(
      client,
      actor.tenantId,
      governanceOp(actor, 'role.created', {
        roleId: role.id,
        name: role.name,
        templateKey: role.templateKey,
        permissions: role.permissions,
      }),
    );
    return role;
  }

  private async getRole(client: PoolClient, roleId: string): Promise<RoleView> {
    const { rows } = await client.query<RoleRow>(`${ROLE_SELECT} WHERE r.id = $2`, [now(), roleId]);
    if (!rows[0]) throw new NotFoundError('Rôle introuvable');
    return toRole(rows[0]);
  }

  private async lockActiveRole(client: PoolClient, roleId: string): Promise<RoleRow> {
    const { rows } = await client.query<RoleRow>(
      `SELECT id, template_key, name, description, permissions, version, status, updated_at,
         0 AS active_assignments
       FROM roles WHERE id = $1 FOR UPDATE`,
      [roleId],
    );
    if (!rows[0]) throw new NotFoundError('Rôle introuvable');
    if (rows[0].status !== 'active') throw new ConflictError('Rôle archivé');
    return rows[0];
  }

  private async holdsRole(client: PoolClient, userId: string, roleId: string): Promise<boolean> {
    const at = now();
    const { rowCount } = await client.query(
      // Attribution en cours ou à venir : on ne modifie pas un rôle qu'on va détenir.
      `SELECT 1 FROM user_roles WHERE user_id = $1 AND role_id = $2
         AND (ends_at IS NULL OR ends_at > $3)`,
      [userId, roleId, at],
    );
    return (rowCount ?? 0) > 0;
  }

  private async getAssignment(client: PoolClient, id: string): Promise<AssignmentView> {
    const { rows } = await client.query<AssignmentRow>(`${ASSIGNMENT_SELECT} WHERE ur.id = $1`, [
      id,
    ]);
    return toAssignment(rows[0]!);
  }
}

function parsePermissions(input: unknown): PermissionGrant[] {
  const parsed = permissionSetSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ValidationError(
      `permissions${first?.path.length ? `.${first.path.join('.')}` : ''} : ${first?.message ?? 'invalide'}`,
    );
  }
  return parsed.data;
}

function duplicateName(err: { code?: string }): never {
  if (err.code === '23505') throw new ConflictError('Un rôle actif porte déjà ce nom');
  throw err;
}
