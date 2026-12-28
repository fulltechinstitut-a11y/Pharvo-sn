/** Identité authentifiée attachée à chaque requête protégée. */
export interface AuthContext {
  tenantId: string;
  userId: string;
  sessionId: string;
  deviceId: string;
  isOwner: boolean;
  mfaVerified: boolean;
  mfaEnrolled: boolean;
  /**
   * Mot de passe provisoire à remplacer avant tout autre accès. Back-office seulement : le poste
   * de caisse n'a pas d'écran pour le changer et l'on y entre surtout par PIN.
   */
  passwordChangeRequired: boolean;
}

export interface RequestMeta {
  ip: string | null;
}

/**
 * Code à 6 chiffres du titulaire (ADR-0033) : désactivé, sauf si `OWNER_MFA=required`. Ne concerne
 * pas l'espace d'administration PHARVO, où le code reste toujours exigé.
 */
export const ownerCodeRequired = (): boolean => process.env.OWNER_MFA === 'required';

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
/** Première activation : le temps d'installer une application d'authentification. */
export const MFA_ENROLL_TTL_MS = 30 * 60 * 1000;
/** Sur un appareil de back-office, le code à 6 chiffres du titulaire est redemandé après 30 jours. */
export const DEVICE_TRUST_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_FAILED_ATTEMPTS = 5;
export const LOCK_DURATION_MS = 15 * 60 * 1000;
