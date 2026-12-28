import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { emailSchema } from '@pharvo/domain';
import { z } from 'zod';
import { NotFoundError } from '../common/errors';
import { parseBody } from '../common/validation';
import { PermissionsService } from '../access/permissions.service';
import { AccountService } from './account.service';
import { AccessLogService } from './access-log.service';
import { AuthService } from './auth.service';
import type { AuthContext, RequestMeta } from './auth.types';
import { AllowPendingMfa, AllowProvisionalPassword, CurrentAuth, Meta, Public } from './decorators';
import { DevicesService } from './devices.service';
import { requireOwner } from './governance';
import { UsersService } from './users.service';

const uuid = z.string().uuid();
const reasonBody = z.object({ reason: z.string().trim().min(3).max(500) });
const deviceCredentials = { deviceId: z.string().min(1), deviceSecret: z.string().min(1) };

function idParam(value: string): string {
  if (!uuid.safeParse(value).success) throw new NotFoundError('Ressource introuvable');
  return value;
}

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly account: AccountService,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  login(@Body() body: unknown, @Meta() meta: RequestMeta) {
    const input = parseBody(
      z.object({ ...deviceCredentials, login: z.string().min(1), password: z.string().min(1) }),
      body,
    );
    return this.auth.loginWithPassword(input, meta);
  }

  /** Connexion quotidienne : e-mail et mot de passe. L'appareil est reconnu sans rien demander. */
  @Public()
  @Post('email-login')
  @HttpCode(200)
  emailLogin(@Body() body: unknown, @Meta() meta: RequestMeta) {
    const input = parseBody(
      z
        .object({
          email: emailSchema,
          password: z.string().min(1).max(200),
          deviceId: z.string().min(1).max(100).optional(),
          deviceSecret: z.string().min(1).max(200).optional(),
        })
        .strict(),
      body,
    );
    return this.auth.loginWithEmail(input, meta);
  }

  /** Ajout d'un appareil avec le compte du titulaire (e-mail, mot de passe, code s'il est exigé). */
  @Public()
  @Post('enroll-device')
  @HttpCode(200)
  enrollDevice(@Body() body: unknown, @Meta() meta: RequestMeta) {
    const input = parseBody(
      z
        .object({
          /** Adresse e-mail vérifiée, ou ancien identifiant. */
          login: z.string().trim().min(1).max(120),
          password: z.string().min(1).max(200),
          code: z
            .string()
            .regex(/^[0-9]{6}$/, 'Code à 6 chiffres')
            .optional(),
          deviceName: z.string().trim().min(2).max(60),
          kind: z.enum(['pos', 'backoffice']),
        })
        .strict(),
      body,
    );
    return this.auth.enrollDevice(input, meta);
  }

  @Public()
  @Post('pin-login')
  @HttpCode(200)
  pinLogin(@Body() body: unknown, @Meta() meta: RequestMeta) {
    const input = parseBody(
      z.object({ ...deviceCredentials, login: z.string().min(1), pin: z.string().min(1) }),
      body,
    );
    return this.auth.loginWithPin(input, meta);
  }

  @AllowPendingMfa()
  @Get('me')
  me(@CurrentAuth() auth: AuthContext) {
    return this.auth.me(auth);
  }

  @AllowPendingMfa()
  @Post('mfa/setup')
  @HttpCode(200)
  setupMfa(@CurrentAuth() auth: AuthContext) {
    return this.auth.setupMfa(auth);
  }

  @AllowPendingMfa()
  @Post('mfa/activate')
  @HttpCode(204)
  async activateMfa(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
    @Meta() meta: RequestMeta,
  ) {
    const { code } = parseBody(z.object({ code: z.string() }), body);
    await this.auth.activateMfa(auth, code, meta);
  }

  @AllowPendingMfa()
  @Post('mfa/verify')
  @HttpCode(204)
  async verifyMfa(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
    @Meta() meta: RequestMeta,
  ) {
    const { code } = parseBody(z.object({ code: z.string() }), body);
    await this.auth.verifyMfa(auth, code, meta);
  }

  @AllowPendingMfa()
  @Post('logout')
  @HttpCode(204)
  async logout(@CurrentAuth() auth: AuthContext, @Meta() meta: RequestMeta) {
    await this.auth.logout(auth, meta);
  }

  @AllowProvisionalPassword()
  @Post('password')
  @HttpCode(204)
  async changePassword(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
    @Meta() meta: RequestMeta,
  ) {
    const input = parseBody(
      z.object({ currentPassword: z.string(), newPassword: z.string() }),
      body,
    );
    await this.auth.changePassword(auth, input.currentPassword, input.newPassword, meta);
  }

  /** Ajouter ou changer son adresse : un lien de vérification y est envoyé. */
  @Post('email')
  @HttpCode(202)
  async requestEmail(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
    @Meta() meta: RequestMeta,
  ) {
    const input = parseBody(
      z.object({ email: emailSchema, password: z.string().min(1).max(200) }).strict(),
      body,
    );
    await this.account.requestEmail(auth, input.email, input.password, meta);
    return { sent: true };
  }

  @Get('sessions')
  sessions(@CurrentAuth() auth: AuthContext) {
    return this.auth.listSessions(auth);
  }

  @Post('sessions/:id/revoke')
  @HttpCode(204)
  async revokeSession(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Meta() meta: RequestMeta,
  ) {
    await this.auth.revokeSession(auth, idParam(id), meta);
  }
}

const linkToken = z.string().min(20).max(100);

/** Liens reçus par e-mail : publics, le jeton à usage unique fait foi. Toujours en POST. */
@Public()
@Controller('auth')
export class PasswordResetController {
  constructor(private readonly account: AccountService) {}

  @Post('password-reset')
  @HttpCode(202)
  async request(@Body() body: unknown, @Meta() meta: RequestMeta) {
    await this.account.requestReset(
      parseBody(z.object({ email: emailSchema }).strict(), body).email,
      meta,
    );
    return { sent: true };
  }

  @Post('password-reset/confirm')
  @HttpCode(200)
  confirm(@Body() body: unknown, @Meta() meta: RequestMeta) {
    const input = parseBody(
      z
        .object({
          token: linkToken,
          password: z.string().min(1).max(200),
          deviceName: z.string().trim().min(2).max(60),
        })
        .strict(),
      body,
    );
    return this.account.confirmReset(input.token, input.password, input.deviceName, meta);
  }

  @Post('email/preview')
  @HttpCode(200)
  emailPreview(@Body() body: unknown) {
    return this.account.emailPreview(
      parseBody(z.object({ token: linkToken }).strict(), body).token,
    );
  }

  @Post('email/confirm')
  @HttpCode(200)
  confirmEmail(@Body() body: unknown, @Meta() meta: RequestMeta) {
    return this.account.confirmEmail(
      parseBody(z.object({ token: linkToken }).strict(), body).token,
      meta,
    );
  }
}

@Controller('users')
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly perms: PermissionsService,
  ) {}

  @Get()
  async list(@CurrentAuth() auth: AuthContext) {
    const { scope } = await this.perms.require(auth, 'users_groups', 'view');
    return this.users.list(auth, scope);
  }

  @Post()
  async create(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    // Droits vérifiés avant la validation : un refus est toujours un refus journalisé.
    await this.perms.require(auth, 'users_groups', 'create');
    const input = parseBody(
      z.object({
        fullName: z.string().trim().min(2).max(120),
        login: z.string().trim().min(3).max(40),
        password: z.string(),
        pin: z.string().optional(),
        isOwner: z.boolean().optional(),
      }),
      body,
    );
    return this.users.create(auth, input);
  }

  @Post(':id/suspend')
  @HttpCode(200)
  async suspend(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'users_groups', 'configure');
    return this.users.suspend(auth, idParam(id), parseBody(reasonBody, body).reason);
  }

  @Post(':id/reactivate')
  @HttpCode(200)
  async reactivate(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    await this.perms.require(auth, 'users_groups', 'configure');
    return this.users.reactivate(auth, idParam(id), parseBody(reasonBody, body).reason);
  }

  @Post(':id/disable')
  @HttpCode(200)
  async disable(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'users_groups', 'configure');
    return this.users.disable(auth, idParam(id), parseBody(reasonBody, body).reason);
  }

  @Post(':id/pin')
  @HttpCode(204)
  async setPin(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'users_groups', 'configure');
    await this.users.setPin(auth, idParam(id), parseBody(z.object({ pin: z.string() }), body).pin);
  }
}

/** Postes : consultation selon « Paramètres officine » ; enregistrement et retrait réservés au titulaire. */
@Controller('devices')
export class DevicesController {
  constructor(
    private readonly devices: DevicesService,
    private readonly accessLog: AccessLogService,
    private readonly perms: PermissionsService,
  ) {}

  @Get()
  async list(@CurrentAuth() auth: AuthContext) {
    await this.perms.require(auth, 'settings', 'view');
    return this.devices.list(auth);
  }

  @Post()
  async register(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await requireOwner(auth, this.accessLog, 'devices.register');
    const input = parseBody(
      z.object({ name: z.string().trim().min(2).max(80), kind: z.enum(['pos', 'backoffice']) }),
      body,
    );
    return this.devices.register(auth, input.name, input.kind);
  }

  @Post(':id/revoke')
  @HttpCode(200)
  async revoke(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await requireOwner(auth, this.accessLog, 'devices.revoke');
    return this.devices.revoke(auth, idParam(id), parseBody(reasonBody, body).reason);
  }
}

@Controller('access-log')
export class AccessLogController {
  constructor(
    private readonly accessLog: AccessLogService,
    private readonly perms: PermissionsService,
  ) {}

  @Get()
  async list(@CurrentAuth() auth: AuthContext, @Query('limit') limit?: string) {
    await this.perms.require(auth, 'audit_log', 'view');
    const n = Math.min(Math.max(Number(limit) || 100, 1), 500);
    return this.accessLog.list(auth.tenantId, n);
  }
}
