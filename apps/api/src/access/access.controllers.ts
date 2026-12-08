import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { NotFoundError, ValidationError } from '../common/errors';
import { parseBody } from '../common/validation';
import type { AuthContext } from '../identity/auth.types';
import { CurrentAuth } from '../identity/decorators';
import { JournalService } from '../journal/journal.service';
import { GroupsService } from './groups.service';
import { PermissionsService } from './permissions.service';
import { RolesService } from './roles.service';

const uuid = z.string().uuid();
const isoDate = z.string().datetime({ offset: true });
const reason = z.string().trim().min(3).max(500);
const optionalReason = reason.optional();
const color = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .nullable()
  .optional();
const description = z.string().trim().max(300).nullable().optional();

function idParam(value: string): string {
  if (!uuid.safeParse(value).success) throw new NotFoundError('Ressource introuvable');
  return value;
}

function optionalUuid(value: string | undefined, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (!uuid.safeParse(value).success) throw new ValidationError(`${name} invalide`);
  return value;
}

/** Permissions effectives de l'utilisateur connecté : l'écran n'affiche que ce qui est permis. */
@Controller('auth/permissions')
export class MyPermissionsController {
  constructor(private readonly perms: PermissionsService) {}

  @Get()
  mine(@CurrentAuth() auth: AuthContext) {
    return this.perms.effective(auth);
  }
}

@Controller('groups')
export class GroupsController {
  constructor(
    private readonly groups: GroupsService,
    private readonly perms: PermissionsService,
  ) {}

  @Get()
  async list(@CurrentAuth() auth: AuthContext) {
    const { scope } = await this.perms.require(auth, 'users_groups', 'view');
    return this.groups.list(auth, scope);
  }

  @Post()
  async create(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'users_groups', 'create');
    const input = parseBody(
      z.object({ name: z.string().trim().min(1).max(60), description, color }),
      body,
    );
    return this.groups.create(auth, input);
  }

  @Post(':id')
  @HttpCode(200)
  async update(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'users_groups', 'configure');
    const input = parseBody(
      z.object({ name: z.string().trim().min(1).max(60).optional(), description, color }),
      body,
    );
    return this.groups.update(auth, idParam(id), input);
  }

  @Post(':id/archive')
  @HttpCode(200)
  async archive(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'users_groups', 'configure');
    return this.groups.archive(auth, idParam(id), parseBody(z.object({ reason }), body).reason);
  }

  /** Affectations du groupe ; `?at=` donne la composition à un instant passé. */
  @Get(':id/members')
  async members(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Query('at') at?: string,
  ) {
    const { scope } = await this.perms.require(auth, 'users_groups', 'view');
    if (at !== undefined && !isoDate.safeParse(at).success)
      throw new ValidationError('at : date ISO 8601 attendue');
    return this.groups.members(auth, scope, idParam(id), at ? new Date(at) : undefined);
  }

  @Post(':id/members')
  async addMember(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    await this.perms.require(auth, 'users_groups', 'create');
    const input = parseBody(
      z.object({
        userId: uuid,
        jobFunction: z.string().trim().min(1).max(60).nullable().optional(),
        isLead: z.boolean().optional(),
        startsAt: isoDate.optional(),
        endsAt: isoDate.nullable().optional(),
        replacesUserId: uuid.nullable().optional(),
        reason: optionalReason,
      }),
      body,
    );
    const { reason: why, ...member } = input;
    return this.groups.addMember(auth, idParam(id), member, why ?? null);
  }
}

@Controller('memberships')
export class MembershipsController {
  constructor(
    private readonly groups: GroupsService,
    private readonly perms: PermissionsService,
  ) {}

  @Post(':id/end')
  @HttpCode(200)
  async end(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'users_groups', 'configure');
    const input = parseBody(z.object({ reason, endsAt: isoDate.optional() }), body);
    return this.groups.endMembership(auth, idParam(id), input.reason, input.endsAt);
  }
}

const permissionsBody = z.array(z.unknown());

@Controller('roles')
export class RolesController {
  constructor(
    private readonly roles: RolesService,
    private readonly perms: PermissionsService,
  ) {}

  @Get('templates')
  async templates(@CurrentAuth() auth: AuthContext) {
    await this.perms.require(auth, 'roles_permissions', 'view');
    return this.roles.templates();
  }

  @Get()
  async list(@CurrentAuth() auth: AuthContext) {
    await this.perms.require(auth, 'roles_permissions', 'view');
    return this.roles.list(auth);
  }

  @Get('assignments')
  async assignments(
    @CurrentAuth() auth: AuthContext,
    @Query('userId') userId?: string,
    @Query('roleId') roleId?: string,
  ) {
    await this.perms.require(auth, 'roles_permissions', 'view');
    return this.roles.assignments(auth, {
      userId: optionalUuid(userId, 'userId'),
      roleId: optionalUuid(roleId, 'roleId'),
    });
  }

  @Post()
  async create(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'roles_permissions', 'create');
    const input = parseBody(
      z.object({
        name: z.string().trim().min(1).max(60),
        description,
        templateKey: z.string().optional(),
        permissions: permissionsBody.optional(),
      }),
      body,
    );
    return this.roles.create(auth, input);
  }

  @Post(':id')
  @HttpCode(200)
  async update(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'roles_permissions', 'configure');
    const input = parseBody(
      z.object({
        name: z.string().trim().min(1).max(60).optional(),
        description,
        permissions: permissionsBody.optional(),
        reason,
      }),
      body,
    );
    const { reason: why, ...changes } = input;
    return this.roles.update(auth, idParam(id), changes, why);
  }

  @Post(':id/archive')
  @HttpCode(200)
  async archive(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'roles_permissions', 'configure');
    return this.roles.archive(auth, idParam(id), parseBody(z.object({ reason }), body).reason);
  }

  @Post(':id/assign')
  async assign(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'roles_permissions', 'configure');
    const input = parseBody(
      z.object({
        userId: uuid,
        startsAt: isoDate.optional(),
        endsAt: isoDate.nullable().optional(),
        reason: optionalReason,
      }),
      body,
    );
    const { reason: why, ...assignment } = input;
    return this.roles.assign(auth, idParam(id), assignment, why ?? null);
  }
}

@Controller('role-assignments')
export class RoleAssignmentsController {
  constructor(
    private readonly roles: RolesService,
    private readonly perms: PermissionsService,
  ) {}

  @Post(':id/revoke')
  @HttpCode(200)
  async revoke(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'roles_permissions', 'configure');
    return this.roles.revoke(auth, idParam(id), parseBody(z.object({ reason }), body).reason);
  }
}

/** Types d'opérations de gouvernance consultables par l'auditeur (B-06). */
const GOVERNANCE_PREFIXES = ['user.', 'device.', 'group.', 'membership.', 'role.', 'user_role.'];

@Controller('governance')
export class GovernanceController {
  constructor(
    private readonly journal: JournalService,
    private readonly perms: PermissionsService,
  ) {}

  /** Historique des changements de comptes, groupes, rôles et permissions (avant / après). */
  @Get('history')
  async history(@CurrentAuth() auth: AuthContext, @Query('limit') limit?: string) {
    await this.perms.requireAny(auth, [
      { module: 'roles_permissions', action: 'view' },
      { module: 'audit_log', action: 'view' },
    ]);
    const n = Math.min(Math.max(Number(limit) || 100, 1), 500);
    return this.journal.listByTypePrefixes(auth.tenantId, GOVERNANCE_PREFIXES, n);
  }
}
