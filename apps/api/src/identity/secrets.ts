import { hash, verify } from '@node-rs/argon2';
import * as OTPAuth from 'otpauth';
import { ValidationError } from '../common/errors';

// Paramètres argon2id recommandés par l'OWASP (19 Mio, 2 passes).
const ARGON2 = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export const PASSWORD_MIN_LENGTH = 10;

export function assertPasswordPolicy(password: string): void {
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new ValidationError(
      `Le mot de passe doit contenir au moins ${PASSWORD_MIN_LENGTH} caractères`,
    );
  }
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
    throw new ValidationError('Le mot de passe doit contenir des lettres et des chiffres');
  }
}

export function assertPinPolicy(pin: string): void {
  if (!/^[0-9]{4,6}$/.test(pin)) throw new ValidationError('Le PIN doit contenir 4 à 6 chiffres');
  if (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) {
    throw new ValidationError('PIN trop simple (chiffres identiques ou consécutifs)');
  }
}

export function hashSecret(secret: string): Promise<string> {
  return hash(secret, ARGON2);
}

let dummyHash: Promise<string> | null = null;

/** Vérifie un secret ; sans hachage connu, effectue un calcul factice (temps constant). */
export async function verifySecret(storedHash: string | null, secret: string): Promise<boolean> {
  if (!storedHash) {
    dummyHash ??= hashSecret('pharvo-dummy-secret-0');
    await verify(await dummyHash, secret).catch(() => false);
    return false;
  }
  return verify(storedHash, secret).catch(() => false);
}

// TOTP (RFC 6238) ----------------------------------------------------------------------------
const TOTP_PERIOD = 30;

function totp(secretBase32: string, label: string): OTPAuth.TOTP {
  return new OTPAuth.TOTP({
    issuer: 'PHARVO',
    label,
    algorithm: 'SHA1',
    digits: 6,
    period: TOTP_PERIOD,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
}

export function newTotpSecret(): string {
  return new OTPAuth.Secret({ size: 20 }).base32;
}

export function totpUri(secretBase32: string, label: string): string {
  return totp(secretBase32, label).toString();
}

/**
 * Vérifie un code TOTP (tolérance ±30 s) et retourne son pas de temps,
 * ou null si invalide ou déjà utilisé (anti-rejeu : pas strictement croissant).
 */
export function verifyTotp(
  secretBase32: string,
  code: string,
  lastStep: number | null,
  now = Date.now(),
): number | null {
  if (!/^[0-9]{6}$/.test(code)) return null;
  const delta = totp(secretBase32, 'x').validate({ token: code, timestamp: now, window: 1 });
  if (delta === null) return null;
  const step = Math.floor(now / 1000 / TOTP_PERIOD) + delta;
  return lastStep !== null && step <= lastStep ? null : step;
}

/** Génère le code courant (utilisé par les tests et l'outil d'amorçage). */
export function currentTotp(secretBase32: string, now = Date.now()): string {
  return totp(secretBase32, 'x').generate({ timestamp: now });
}
