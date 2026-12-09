/** Identité authentifiée attachée à chaque requête protégée. */
export interface AuthContext {
  tenantId: string;
  userId: string;
  sessionId: string;
  deviceId: string;
  isOwner: boolean;
  mfaVerified: boolean;
  mfaEnrolled: boolean;
}

export interface RequestMeta {
  ip: string | null;
}

export type MfaState = 'none' | 'required' | 'enrollment_required';

export interface LoginResult {
  token: string;
  expiresAt: string;
  mfa: MfaState;
  user: { id: string; fullName: string; login: string; isOwner: boolean };
}

/** Durées de session (PRD §14 : verrouillage automatique, révocation). */
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const SESSION_IDLE_MS = 30 * 60 * 1000;
export const MFA_PENDING_TTL_MS = 5 * 60 * 1000;
export const MAX_FAILED_ATTEMPTS = 5;
export const LOCK_DURATION_MS = 15 * 60 * 1000;
