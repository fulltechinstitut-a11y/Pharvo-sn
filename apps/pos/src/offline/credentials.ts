import { OFFLINE_LOGIN_MAX_AGE_DAYS, OFFLINE_PIN_MAX_ATTEMPTS } from '@pharvo/domain';
import type { Cashier } from '../cashier';
import { kv } from './store';

/**
 * Connexion hors-ligne (ADR-0023). À chaque connexion réussie en ligne, le poste garde une
 * empreinte lente (PBKDF2) du PIN ou du mot de passe saisi — jamais le code lui-même. Sans
 * Internet, la même personne peut rouvrir sa session avec ce code, pendant au plus
 * OFFLINE_LOGIN_MAX_AGE_DAYS jours et OFFLINE_PIN_MAX_ATTEMPTS essais faux.
 */

const ITERATIONS = 150_000;

interface OfflineLogin {
  user: Cashier;
  method: 'pin' | 'password';
  salt: string;
  hash: string;
  savedAt: string;
  failures: number;
}

const key = (login: string) => `login:${login.trim().toLowerCase()}`;
const hex = (buf: ArrayBuffer) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function derive(secret: string, saltHex: string): Promise<string> {
  const salt = new Uint8Array(saltHex.match(/../g)!.map((h) => parseInt(h, 16)));
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS },
    material,
    256,
  );
  return hex(bits);
}

export async function rememberOfflineLogin(
  user: Cashier,
  method: 'pin' | 'password',
  secret: string,
): Promise<void> {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)).buffer);
  const record: OfflineLogin = {
    user,
    method,
    salt,
    hash: await derive(secret, salt),
    savedAt: new Date().toISOString(),
    failures: 0,
  };
  await kv.set(key(user.login), record);
}

/** Ouvre une session sans Internet ; lève une erreur lisible sinon. */
export async function offlineLogin(
  login: string,
  method: 'pin' | 'password',
  secret: string,
  now = Date.now(),
): Promise<Cashier> {
  const record = await kv.get<OfflineLogin>(key(login));
  if (!record || record.method !== method) {
    throw new Error(
      'Pas de connexion Internet, et ce compte ne s’est jamais connecté sur ce poste : connexion impossible hors-ligne.',
    );
  }
  if (now - Date.parse(record.savedAt) > OFFLINE_LOGIN_MAX_AGE_DAYS * 86_400_000) {
    throw new Error(
      `Pas de connexion Internet, et votre dernière connexion en ligne date de plus de ${OFFLINE_LOGIN_MAX_AGE_DAYS} jours.`,
    );
  }
  if (record.failures >= OFFLINE_PIN_MAX_ATTEMPTS) {
    throw new Error('Trop de codes faux hors-ligne : reconnectez-vous quand Internet revient.');
  }
  if ((await derive(secret, record.salt)) !== record.hash) {
    await kv.set(key(login), { ...record, failures: record.failures + 1 });
    throw new Error('Code incorrect (vérifié sur ce poste, hors-ligne).');
  }
  if (record.failures) await kv.set(key(login), { ...record, failures: 0 });
  return { ...record.user, offline: true };
}
