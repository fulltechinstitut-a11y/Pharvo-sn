import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { AuthContext, RequestMeta } from './auth.types';

export const IS_PUBLIC = 'pharvo:public';
export const ALLOW_PENDING_MFA = 'pharvo:allow-pending-mfa';
export const ALLOW_PROVISIONAL_PASSWORD = 'pharvo:allow-provisional-password';

/** Route accessible sans session (connexion, santé). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Route accessible avant la vérification MFA du titulaire (enrôlement, vérification, déconnexion). */
export const AllowPendingMfa = () => SetMetadata(ALLOW_PENDING_MFA, true);

/** Route accessible avec un mot de passe provisoire (le remplacer, savoir qui l'on est). */
export const AllowProvisionalPassword = () => SetMetadata(ALLOW_PROVISIONAL_PASSWORD, true);

export interface PharvoRequest {
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
  auth?: AuthContext;
}

export const CurrentAuth = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthContext => {
    const auth = ctx.switchToHttp().getRequest<PharvoRequest>().auth;
    if (!auth) throw new Error('CurrentAuth utilisé sur une route publique');
    return auth;
  },
);

export const Meta = createParamDecorator((_: unknown, ctx: ExecutionContext): RequestMeta => ({
  ip: ctx.switchToHttp().getRequest<PharvoRequest>().ip ?? null,
}));
