/**
 * Identité du poste (ADR-0004) : chaque poste est enregistré une fois par le titulaire.
 * L'identifiant et le secret restent sur ce navigateur ; le secret n'est jamais réaffiché.
 */
export interface DeviceCredentials {
  id: string;
  secret: string;
}

const KEY = 'pharvo.pos.device';

export const deviceStore = {
  get(): DeviceCredentials | null {
    try {
      const raw = localStorage.getItem(KEY);
      return raw ? (JSON.parse(raw) as DeviceCredentials) : null;
    } catch {
      return null;
    }
  },
  set(creds: DeviceCredentials): void {
    localStorage.setItem(KEY, JSON.stringify(creds));
  },
  clear(): void {
    localStorage.removeItem(KEY);
  },
};
