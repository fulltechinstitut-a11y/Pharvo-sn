import { post, tokenStore } from './api';
import { deviceStore } from './device';
import { rememberOfflineLogin } from './offline/credentials';

export type MfaState = 'none' | 'required' | 'enrollment_required';

export interface Cashier {
  id: string;
  fullName: string;
  login: string;
  isOwner: boolean;
  /** Session ouverte sans Internet, avec le code vérifié sur le poste (ADR-0023). */
  offline?: boolean;
}

export interface LoginResult {
  token: string;
  expiresAt: string;
  mfa: MfaState;
  user: Cashier;
}

/**
 * Verrouillage automatique du poste après inactivité (C-07). Le délai réel est réglé par le
 * titulaire (GET /cash/settings) ; cette valeur sert tant qu'il n'est pas chargé.
 */
export const LOCK_AFTER_MS = 10 * 60 * 1000;

const RECENT_KEY = 'pharvo.pos.recent';
const MAX_RECENT = 8;

/**
 * Caissiers récemment connectés sur ce poste : un bouton par personne évite de retaper
 * son identifiant. Seuls le nom et l'identifiant sont conservés, jamais le PIN.
 */
export const recentCashiers = {
  list(): Pick<Cashier, 'login' | 'fullName'>[] {
    try {
      return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as Pick<
        Cashier,
        'login' | 'fullName'
      >[];
    } catch {
      return [];
    }
  },
  remember(c: Pick<Cashier, 'login' | 'fullName'>): void {
    const next = [
      { login: c.login, fullName: c.fullName },
      ...this.list().filter((x) => x.login !== c.login),
    ];
    localStorage.setItem(RECENT_KEY, JSON.stringify(next.slice(0, MAX_RECENT)));
  },
  forget(login: string): void {
    localStorage.setItem(RECENT_KEY, JSON.stringify(this.list().filter((x) => x.login !== login)));
  },
};

/** Ouvre une session sur ce poste, par PIN (employés) ou mot de passe (titulaire). */
export async function openSession(
  method: 'pin' | 'password',
  login: string,
  secret: string,
): Promise<LoginResult> {
  const device = deviceStore.get();
  if (!device) throw new Error('Poste non enregistré');
  const r = await post<LoginResult>(method === 'pin' ? '/auth/pin-login' : '/auth/login', {
    deviceId: device.id,
    deviceSecret: device.secret,
    login: login.trim().toLowerCase(),
    ...(method === 'pin' ? { pin: secret } : { password: secret }),
  });
  tokenStore.set(r.token);
  // Empreinte du code pour pouvoir rouvrir la session sans Internet (jamais le code lui-même).
  // Jamais pour le titulaire : son mot de passe ouvre aussi le back-office, même son empreinte ne
  // reste pas sur un poste de caisse.
  if (r.mfa === 'none' && !r.user.isOwner)
    await rememberOfflineLogin(r.user, method, secret).catch(() => undefined);
  return r;
}

/** Ferme la session côté serveur : un poste verrouillé n'a plus de session ouverte. */
export async function closeSession(): Promise<void> {
  if (!tokenStore.get()) return;
  try {
    await post('/auth/logout');
  } catch {
    /* session déjà expirée ou révoquée */
  }
  tokenStore.clear();
}
