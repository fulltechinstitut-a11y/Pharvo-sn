import { Injectable } from '@nestjs/common';
import type { PermissionScope } from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';
import { now, PermissionsService } from './permissions.service';

export interface GroupView {
  id: string;
  name: string;
  description: string | null;
  color: string | null;
  status: 'active' | 'archived';
  activeMembers: number;
  createdAt: string;
}

export interface MembershipView {
  id: string;
  groupId: string;
  userId: string;
  userFullName: string;
  jobFunction: string | null;
  isLead: boolean;
  replacesUserId: string | null;
  startsAt: string;
  endsAt: string | null;
  createdBy: string;
  endedBy: string | null;
  endReason: string | null;
}

export interface GroupInput {
  name?: string | undefined;
  description?: string | null | undefined;
  color?: string | null | undefined;
}

export interface MemberInput {
  userId: string;
  jobFunction?: string | null | undefined;
  isLead?: boolean | undefined;
  startsAt?: string | undefined;
  endsAt?: string | null | undefined;
  replacesUserId?: string | null | undefined;
}

interface GroupRow {
  id: string;
  name: string;
  description: string | null;
  color: string | null;
  status: 'active' | 'archived';
  active_members: string;
  created_at: Date;
}

interface MembershipRow {
  id: string;
  group_id: string;
  user_id: string;
  full_name: string;
  job_function: string | null;
  is_lead: boolean;
  replaces_user_id: string | null;
  starts_at: Date;
  ends_at: Date | null;
  created_by: string;
  ended_by: string | null;
  end_reason: string | null;
}

const toGroup = (r: GroupRow): GroupView => ({
  id: r.id,
  name: r.name,
  description: r.description,
  color: r.color,
  status: r.status,
  activeMembers: Number(r.active_members),
  createdAt: r.created_at.toISOString(),
});

const toMembership = (r: MembershipRow): MembershipView => ({
  id: r.id,
  groupId: r.group_id,
  userId: r.user_id,
  userFullName: r.full_name,
  jobFunction: r.job_function,
  isLead: r.is_lead,
  replacesUserId: r.replaces_user_id,
  startsAt: r.starts_at.toISOString(),
  endsAt: r.ends_at?.toISOString() ?? null,
  createdBy: r.created_by,
  endedBy: r.ended_by,
  endReason: r.end_reason,
});

const GROUP_SELECT = `SELECT g.id, g.name, g.description, g.color, g.status, g.created_at,
  (SELECT count(DISTINCT m.user_id) FROM group_memberships m
    WHERE m.group_id = g.id AND m.starts_at <= $1 AND (m.ends_at IS NULL OR m.ends_at > $1)
  ) AS active_members
  FROM groups g`;

const MEMBERSHIP_SELECT = `SELECT m.id, m.group_id, m.user_id, u.full_name, m.job_function,
  m.is_lead, m.replaces_user_id, m.starts_at, m.ends_at, m.created_by, m.ended_by, m.end_reason
  FROM group_memberships m JOIN users u ON u.id = m.user_id`;

/** Condition « membre actif de ce groupe à l'instant $1 » pour l'utilisateur $2. */
const ACTIVE_MEMBER = (alias: string, leadOnly: boolean) =>
  `EXISTS (SELECT 1 FROM group_memberships x WHERE x.group_id = ${alias}.id AND x.user_id = $2
    AND x.starts_at <= $1 AND (x.ends_at IS NULL OR x.ends_at > $1)${leadOnly ? ' AND x.is_lead' : ''})`;

/**
 * Groupes (équipes, shifts) et affectations datées (PRD Epic A).
 * Un groupe organise ; il ne donne aucun droit et n'a aucun identifiant de connexion.
 * Les anciennes affectations sont conservées pour expliquer les opérations passées.
 */
@Injectable()
export class GroupsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
    private readonly perms: PermissionsService,
  ) {}

  /** Portée « team » : groupes dont on est responsable ; « own » : groupes dont on est membre. */
  async list(auth: AuthContext, scope: PermissionScope): Promise<GroupView[]> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const filter = scope === 'all' ? '' : `WHERE ${ACTIVE_MEMBER('g', scope === 'team')}`;
      const params: unknown[] = scope === 'all' ? [now()] : [now(), auth.userId];
      const { rows } = await client.query<GroupRow>(
        `${GROUP_SELECT} ${filter} ORDER BY g.status, g.name`,
        params,
      );
      return rows.map(toGroup);
    });
  }

  async create(auth: AuthContext, input: GroupInput & { name: string }): Promise<GroupView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client
        .query<{ id: string }>(
          `INSERT INTO groups (tenant_id, name, description, color, created_by)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [
            auth.tenantId,
            input.name.trim(),
            input.description ?? null,
            input.color ?? null,
            auth.userId,
          ],
        )
        .catch(duplicateName);
      const group = await this.getGroup(client, rows[0]!.id);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'group.created', {
          groupId: group.id,
          name: group.name,
          description: group.description,
          color: group.color,
        }),
      );
      return group;
    });
  }

  async update(auth: AuthContext, groupId: string, input: GroupInput): Promise<GroupView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const before = await this.lockActiveGroup(client, groupId);
      await client
        .query(`UPDATE groups SET name = $2, description = $3, color = $4 WHERE id = $1`, [
          groupId,
          input.name?.trim() ?? before.name,
          input.description === undefined ? before.description : input.description,
          input.color === undefined ? before.color : input.color,
        ])
        .catch(duplicateName);
      const after = await this.getGroup(client, groupId);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'group.updated', {
          groupId,
          before: { name: before.name, description: before.description, color: before.color },
          after: { name: after.name, description: after.description, color: after.color },
        }),
      );
      return after;
    });
  }

  /** Archive un groupe et clôture ses affectations en cours ; l'historique reste consultable. */
  async archive(auth: AuthContext, groupId: string, reason: string): Promise<GroupView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      await this.lockActiveGroup(client, groupId);
      const at = now();
      const ended = await client.query(
        `UPDATE group_memberships SET ends_at = GREATEST($2::timestamptz, starts_at),
           ended_by = $3, end_reason = 'group_archived'
         WHERE group_id = $1 AND (ends_at IS NULL OR ends_at > $2)`,
        [groupId, at, auth.userId],
      );
      await client.query(`UPDATE groups SET status = 'archived' WHERE id = $1`, [groupId]);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(
          auth,
          'group.archived',
          { groupId, endedMemberships: ended.rowCount ?? 0 },
          reason,
        ),
      );
      return this.getGroup(client, groupId);
    });
  }

  /**
   * Historique des affectations d'un groupe ; avec `at`, seulement celles actives à cet instant
   * (« qui travaillait dans l'équipe Nuit le 3 mars à 2 h ? »).
   */
  async members(
    auth: AuthContext,
    scope: PermissionScope,
    groupId: string,
    at?: Date,
  ): Promise<MembershipView[]> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      await this.getGroup(client, groupId);
      if (scope !== 'all') {
        const visible = await client.query(
          `SELECT 1 FROM groups g WHERE g.id = $3 AND ${ACTIVE_MEMBER('g', scope === 'team')}`,
          [now(), auth.userId, groupId],
        );
        if (visible.rowCount === 0) {
          await this.perms.deny(auth, {
            module: 'users_groups',
            action: 'view',
            groupId,
            reason: 'out_of_scope',
          });
        }
      }
      const { rows } = at
        ? await client.query<MembershipRow>(
            `${MEMBERSHIP_SELECT} WHERE m.group_id = $1
               AND m.starts_at <= $2 AND (m.ends_at IS NULL OR m.ends_at > $2)
             ORDER BY m.starts_at`,
            [groupId, at],
          )
        : await client.query<MembershipRow>(
            `${MEMBERSHIP_SELECT} WHERE m.group_id = $1 ORDER BY m.starts_at DESC`,
            [groupId],
          );
      return rows.map(toMembership);
    });
  }

  async addMember(
    auth: AuthContext,
    groupId: string,
    input: MemberInput,
    reason: string | null,
  ): Promise<MembershipView> {
    if (!auth.isOwner && input.userId === auth.userId) {
      // Une affectation peut conditionner des droits limités par groupe : pas d'auto-affectation.
      await this.perms.deny(
        auth,
        { reason: 'self_assignment', groupId },
        'Impossible de modifier ses propres affectations',
      );
    }
    const startsAt = input.startsAt ? new Date(input.startsAt) : now();
    const endsAt = input.endsAt ? new Date(input.endsAt) : null;
    if (endsAt && endsAt <= startsAt) throw new ValidationError('La fin doit suivre le début');
    if (input.replacesUserId) {
      if (!endsAt)
        throw new ValidationError('Un remplacement temporaire doit avoir une date de fin');
      if (input.replacesUserId === input.userId)
        throw new ValidationError('Un membre ne peut pas se remplacer lui-même');
    }

    return this.db.withTenant(auth.tenantId, async (client) => {
      await this.lockActiveGroup(client, groupId);
      await this.assertUsable(client, input.userId);
      if (input.replacesUserId) await this.assertExists(client, input.replacesUserId);
      const overlap = await client.query(
        `SELECT 1 FROM group_memberships WHERE group_id = $1 AND user_id = $2
           AND (ends_at IS NULL OR ends_at > $3) AND ($4::timestamptz IS NULL OR starts_at < $4)`,
        [groupId, input.userId, startsAt, endsAt],
      );
      if ((overlap.rowCount ?? 0) > 0)
        throw new ConflictError('Ce membre est déjà affecté à ce groupe sur cette période');

      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO group_memberships (tenant_id, group_id, user_id, job_function, is_lead,
           replaces_user_id, starts_at, ends_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [
          auth.tenantId,
          groupId,
          input.userId,
          input.jobFunction?.trim() || null,
          input.isLead ?? false,
          input.replacesUserId ?? null,
          startsAt,
          endsAt,
          auth.userId,
        ],
      );
      const membership = await this.getMembership(client, rows[0]!.id);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(
          auth,
          'membership.added',
          {
            membershipId: membership.id,
            groupId,
            userId: membership.userId,
            jobFunction: membership.jobFunction,
            isLead: membership.isLead,
            replacesUserId: membership.replacesUserId,
            startsAt: membership.startsAt,
            endsAt: membership.endsAt,
          },
          reason,
        ),
      );
      return membership;
    });
  }

  /** Clôture une affectation (départ du groupe). Une affectation à venir est annulée. */
  async endMembership(
    auth: AuthContext,
    membershipId: string,
    reason: string,
    endsAtInput?: string,
  ): Promise<MembershipView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const current = await client.query<{
        user_id: string;
        group_id: string;
        starts_at: Date;
        ends_at: Date | null;
      }>(
        `SELECT user_id, group_id, starts_at, ends_at FROM group_memberships WHERE id = $1 FOR UPDATE`,
        [membershipId],
      );
      const m = current.rows[0];
      if (!m) throw new NotFoundError('Affectation introuvable');
      if (!auth.isOwner && m.user_id === auth.userId) {
        await this.perms.deny(
          auth,
          { reason: 'self_assignment', membershipId },
          'Impossible de modifier ses propres affectations',
        );
      }
      const at = now();
      if (m.ends_at && m.ends_at <= at) throw new ConflictError('Affectation déjà terminée');
      const requested = endsAtInput ? new Date(endsAtInput) : at;
      if (requested < at)
        throw new ValidationError('La date de fin ne peut pas être dans le passé');
      if (m.ends_at && requested >= m.ends_at)
        throw new ValidationError('La nouvelle date de fin doit avancer la fin prévue');
      const endsAt = requested < m.starts_at ? m.starts_at : requested;

      await client.query(
        `UPDATE group_memberships SET ends_at = $2, ended_by = $3, end_reason = $4 WHERE id = $1`,
        [membershipId, endsAt, auth.userId, reason],
      );
      const membership = await this.getMembership(client, membershipId);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(
          auth,
          'membership.ended',
          { membershipId, groupId: m.group_id, userId: m.user_id, endsAt: membership.endsAt },
          reason,
        ),
      );
      return membership;
    });
  }

  private async getGroup(client: PoolClient, groupId: string): Promise<GroupView> {
    const { rows } = await client.query<GroupRow>(`${GROUP_SELECT} WHERE g.id = $2`, [
      now(),
      groupId,
    ]);
    if (!rows[0]) throw new NotFoundError('Groupe introuvable');
    return toGroup(rows[0]);
  }

  private async lockActiveGroup(
    client: PoolClient,
    groupId: string,
  ): Promise<{ name: string; description: string | null; color: string | null }> {
    const { rows } = await client.query<{
      name: string;
      description: string | null;
      color: string | null;
      status: string;
    }>('SELECT name, description, color, status FROM groups WHERE id = $1 FOR UPDATE', [groupId]);
    if (!rows[0]) throw new NotFoundError('Groupe introuvable');
    if (rows[0].status !== 'active') throw new ConflictError('Groupe archivé');
    return rows[0];
  }

  private async getMembership(client: PoolClient, id: string): Promise<MembershipView> {
    const { rows } = await client.query<MembershipRow>(`${MEMBERSHIP_SELECT} WHERE m.id = $1`, [
      id,
    ]);
    return toMembership(rows[0]!);
  }

  private async assertExists(client: PoolClient, userId: string): Promise<{ status: string }> {
    const { rows } = await client.query<{ status: string }>(
      'SELECT status FROM users WHERE id = $1',
      [userId],
    );
    if (!rows[0]) throw new NotFoundError('Utilisateur introuvable');
    return rows[0];
  }

  private async assertUsable(client: PoolClient, userId: string): Promise<void> {
    const user = await this.assertExists(client, userId);
    if (user.status === 'disabled') throw new ConflictError('Compte désactivé');
  }
}

function duplicateName(err: { code?: string }): never {
  if (err.code === '23505') throw new ConflictError('Un groupe actif porte déjà ce nom');
  throw err;
}
