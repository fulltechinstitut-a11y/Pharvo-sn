import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import {
  activationSchema,
  publicContactsSchema,
  SIGNUP_STATUSES,
  signupInputSchema,
  subscriptionActionSchema,
} from '@pharvo/domain';
import { z } from 'zod';
import { NotFoundError, ValidationError } from '../common/errors';
import { parseBody } from '../common/validation';
import type { RequestMeta } from '../identity/auth.types';
import { Meta, Public } from '../identity/decorators';
import { ActivationService } from './activation.service';
import { ContactsService } from './contacts.service';
import { PlatformAuthService, type PlatformAuthContext } from './platform-auth.service';
import { CurrentAdmin, PlatformGuard, PlatformStep } from './platform.guard';
import { PlatformService } from './platform.service';

const uuid = z.string().uuid();
const reasonBody = z.object({ reason: z.string().trim().min(3).max(500) });
function idParam(value: string): string {
  if (!uuid.safeParse(value).success) throw new NotFoundError('Ressource introuvable');
  return value;
}

/** Demande d'inscription d'une officine : publique, sans compte. */
@Public()
@Controller('signup')
export class SignupController {
  constructor(private readonly platform: PlatformService) {}

  @Post()
  submit(@Body() body: unknown, @Meta() meta: RequestMeta) {
    return this.platform.submitSignup(parseBody(signupInputSchema, body), meta);
  }
}

/** Activation du compte par le lien reçu par e-mail (officine validée). Toujours en POST. */
@Public()
@Controller('activation')
export class ActivationController {
  constructor(private readonly activation: ActivationService) {}

  @Post('preview')
  @HttpCode(200)
  preview(@Body() body: unknown) {
    const { token } = parseBody(z.object({ token: z.string().min(20).max(100) }).strict(), body);
    return this.activation.preview(token);
  }

  @Post()
  @HttpCode(200)
  activate(@Body() body: unknown, @Meta() meta: RequestMeta) {
    return this.activation.activate(parseBody(activationSchema, body), meta);
  }
}

/** Coordonnées publiques de l'équipe PHARVO : lecture libre (site vitrine, écrans publics). */
@Public()
@Controller('public')
export class PublicContactsController {
  constructor(private readonly contacts: ContactsService) {}

  @Get('contacts')
  async get() {
    // Seules les coordonnées sont publiques (pas la date ni l'état de saisie).
    return publicContactsSchema.strip().parse(await this.contacts.get());
  }
}

/** Connexion de l'équipe PHARVO. */
@Public()
@Controller('platform/auth')
export class PlatformAuthController {
  constructor(private readonly auth: PlatformAuthService) {}

  @Post('login')
  @HttpCode(200)
  login(@Body() body: unknown, @Meta() meta: RequestMeta) {
    const input = parseBody(
      z.object({ email: z.string().trim().min(3).max(120), password: z.string().min(1).max(200) }),
      body,
    );
    return this.auth.login(input.email, input.password, meta);
  }

  @UseGuards(PlatformGuard)
  @PlatformStep('mfa')
  @Get('me')
  me(@CurrentAdmin() admin: PlatformAuthContext) {
    return {
      email: admin.email,
      fullName: admin.fullName,
      mfaVerified: admin.mfaVerified,
      mfaEnrolled: admin.mfaEnrolled,
      mustChangePassword: admin.mustChangePassword,
    };
  }

  @UseGuards(PlatformGuard)
  @PlatformStep('mfa')
  @Post('mfa/setup')
  @HttpCode(200)
  setup(@CurrentAdmin() admin: PlatformAuthContext) {
    return this.auth.setupMfa(admin);
  }

  @UseGuards(PlatformGuard)
  @PlatformStep('mfa')
  @Post('mfa/verify')
  @HttpCode(200)
  verify(@CurrentAdmin() admin: PlatformAuthContext, @Body() body: unknown) {
    const { code } = parseBody(z.object({ code: z.string().regex(/^[0-9]{6}$/) }), body);
    return this.auth.verifyMfa(admin, code);
  }

  @UseGuards(PlatformGuard)
  @PlatformStep('password')
  @Post('password')
  @HttpCode(204)
  async password(@CurrentAdmin() admin: PlatformAuthContext, @Body() body: unknown) {
    const input = parseBody(
      z.object({ current: z.string().min(1).max(200), next: z.string().min(1).max(200) }),
      body,
    );
    await this.auth.changePassword(admin, input.current, input.next);
  }

  @UseGuards(PlatformGuard)
  @PlatformStep('mfa')
  @Post('logout')
  @HttpCode(204)
  async logout(@CurrentAdmin() admin: PlatformAuthContext) {
    await this.auth.logout(admin);
  }
}

/** Espace d'administration PHARVO : demandes d'inscription, officines, abonnements. */
@Public()
@UseGuards(PlatformGuard)
@Controller('platform')
export class PlatformAdminController {
  constructor(
    private readonly platform: PlatformService,
    private readonly contacts: ContactsService,
  ) {}

  @Get('contacts')
  getContacts() {
    return this.contacts.get();
  }

  @Post('contacts')
  @HttpCode(200)
  saveContacts(@CurrentAdmin() admin: PlatformAuthContext, @Body() body: unknown) {
    return this.contacts.save(admin, parseBody(publicContactsSchema, body));
  }

  @Get('signups')
  signups(@Query('status') status?: string) {
    const st = z
      .enum(SIGNUP_STATUSES)
      .optional()
      .safeParse(status || undefined);
    if (!st.success) throw new ValidationError('Filtre invalide');
    return this.platform.listSignups(st.data);
  }

  @Post('signups/:id/approve')
  @HttpCode(200)
  approve(@CurrentAdmin() admin: PlatformAuthContext, @Param('id') id: string) {
    return this.platform.approve(admin, idParam(id));
  }

  /** Nouveau lien d'activation (perdu ou expiré) : le précédent est annulé. */
  @Post('signups/:id/activation-link')
  @HttpCode(200)
  resend(@CurrentAdmin() admin: PlatformAuthContext, @Param('id') id: string) {
    return this.platform.resendActivation(admin, idParam(id));
  }

  @Post('signups/:id/review')
  @HttpCode(200)
  review(@CurrentAdmin() admin: PlatformAuthContext, @Param('id') id: string) {
    return this.platform.decide(admin, idParam(id), 'review', null);
  }

  @Post('signups/:id/request-info')
  @HttpCode(200)
  requestInfo(
    @CurrentAdmin() admin: PlatformAuthContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.platform.decide(
      admin,
      idParam(id),
      'request_info',
      parseBody(reasonBody, body).reason,
    );
  }

  @Get('signups/:id/history')
  history(@Param('id') id: string) {
    return this.platform.signupHistory(idParam(id));
  }

  @Post('signups/:id/reject')
  @HttpCode(200)
  reject(
    @CurrentAdmin() admin: PlatformAuthContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.platform.decide(admin, idParam(id), 'reject', parseBody(reasonBody, body).reason);
  }

  @Get('tenants')
  tenants() {
    return this.platform.listTenants();
  }

  @Get('tenants/:id/subscription-events')
  events(@Param('id') id: string) {
    return this.platform.subscriptionHistory(idParam(id));
  }

  @Post('tenants/:id/subscription')
  @HttpCode(200)
  act(@CurrentAdmin() admin: PlatformAuthContext, @Param('id') id: string, @Body() body: unknown) {
    return this.platform.act(admin, idParam(id), parseBody(subscriptionActionSchema, body));
  }
}
