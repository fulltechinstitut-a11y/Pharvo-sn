import {
  createParamDecorator,
  Injectable,
  SetMetadata,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ForbiddenError, UnauthorizedError } from '../common/errors';
import { PlatformAuthService, type PlatformAuthContext } from './platform-auth.service';

const PLATFORM_STEP = 'pharvo:platform-step';
type Step = 'mfa' | 'password';

/** Route accessible avant la fin de la connexion (double authentification, changement de mot de passe). */
export const PlatformStep = (step: Step) => SetMetadata(PLATFORM_STEP, step);

interface PlatformRequest {
  headers: Record<string, string | string[] | undefined>;
  platform?: PlatformAuthContext;
}

/**
 * Garde de l'espace d'administration PHARVO : jeton de session de l'équipe PHARVO (jamais
 * celui d'une officine), double authentification validée, mot de passe provisoire changé.
 */
@Injectable()
export class PlatformGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: PlatformAuthService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<PlatformRequest>();
    const header = req.headers.authorization;
    const value = Array.isArray(header) ? header[0] : header;
    const token = value?.startsWith('Bearer ') ? value.slice(7).trim() : null;
    if (!token) throw new UnauthorizedError();
    const auth = await this.auth.authenticate(token);
    const step = this.reflector.getAllAndOverride<Step | undefined>(PLATFORM_STEP, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (!auth.mfaVerified && step !== 'mfa') {
      throw new UnauthorizedError('Double authentification requise', 'mfa_required');
    }
    if (auth.mfaVerified && auth.mustChangePassword && step !== 'password' && step !== 'mfa') {
      throw new ForbiddenError('Changez d’abord votre mot de passe provisoire');
    }
    req.platform = auth;
    return true;
  }
}

export const CurrentAdmin = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): PlatformAuthContext => {
    const auth = ctx.switchToHttp().getRequest<PlatformRequest>().platform;
    if (!auth) throw new Error('CurrentAdmin hors de PlatformGuard');
    return auth;
  },
);
