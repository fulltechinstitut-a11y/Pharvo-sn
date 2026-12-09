import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UnauthorizedError } from '../common/errors';
import { AuthService } from './auth.service';
import { ALLOW_PENDING_MFA, IS_PUBLIC, type PharvoRequest } from './decorators';

/**
 * Garde globale : toute route exige une session valide, sauf @Public().
 * Le titulaire doit avoir validé sa double authentification, sauf sur @AllowPendingMfa().
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = ctx.switchToHttp().getRequest<PharvoRequest>();
    const header = req.headers.authorization;
    const value = Array.isArray(header) ? header[0] : header;
    const token = value?.startsWith('Bearer ') ? value.slice(7).trim() : null;
    if (!token) throw new UnauthorizedError();

    const auth = await this.auth.authenticate(token);
    const pendingMfa = auth.isOwner && !auth.mfaVerified;
    if (pendingMfa && !this.reflector.getAllAndOverride<boolean>(ALLOW_PENDING_MFA, targets)) {
      throw new UnauthorizedError(
        auth.mfaEnrolled
          ? 'Double authentification requise'
          : 'Activation de la double authentification requise',
        auth.mfaEnrolled ? 'mfa_required' : 'mfa_enrollment_required',
      );
    }
    req.auth = auth;
    return true;
  }
}
