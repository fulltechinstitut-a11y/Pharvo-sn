import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

const DEVICE = { id: '11111111-1111-4111-8111-111111111111', secret: 's' };

/** Simule l'API : chaque chemin renvoie le corps donné (200) ou un statut d'erreur. */
function mockApi(routes: Record<string, unknown | { status: number; body: unknown }>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = url.replace(/^\/api/, '').split('?')[0]!;
      const r = routes[path];
      if (r && typeof r === 'object' && 'status' in r) {
        const e = r as { status: number; body: unknown };
        return new Response(JSON.stringify(e.body), { status: e.status });
      }
      return new Response(JSON.stringify(r ?? { status: 'ok' }));
    }),
  );
}

const cashier = {
  id: 'u1',
  fullName: 'Moussa Fall',
  login: 'moussa.fall',
  isOwner: false,
  mfaEnrolled: false,
  mfaVerified: false,
};

describe('Back-office App', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    window.location.hash = '';
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('demande l’identité du poste à la première ouverture', () => {
    mockApi({});
    render(<App />);
    expect(screen.getByText('Enregistrer ce poste')).toBeTruthy();
  });

  it('affiche la connexion quand le poste est connu et qu’aucune session n’est ouverte', async () => {
    localStorage.setItem('pharvo.device', JSON.stringify(DEVICE));
    mockApi({});
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Se connecter' })).toBeTruthy();
  });

  it('demande le code MFA au titulaire avant d’ouvrir le back-office', async () => {
    localStorage.setItem('pharvo.device', JSON.stringify(DEVICE));
    sessionStorage.setItem('pharvo.session', 'jeton');
    mockApi({ '/auth/me': { ...cashier, isOwner: true, mfaEnrolled: true, mfaVerified: false } });
    render(<App />);
    expect(await screen.findByText('Code de vérification')).toBeTruthy();
  });

  it('n’affiche que les modules permis (B-05)', async () => {
    localStorage.setItem('pharvo.device', JSON.stringify(DEVICE));
    sessionStorage.setItem('pharvo.session', 'jeton');
    mockApi({
      '/auth/me': cashier,
      '/auth/permissions': {
        isOwner: false,
        roles: [{ id: 'r1', name: 'Responsable de shift' }],
        activeGroups: [],
        permissions: [{ module: 'users_groups', action: 'view', scope: 'team', limits: {} }],
      },
      '/users': [],
      '/groups': [],
    });
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Utilisateurs' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Groupes et équipes' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Rôles et permissions' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Postes' })).toBeNull();
    // Sans permission de création, pas de bouton « Nouveau compte ».
    expect(screen.queryByRole('button', { name: 'Nouveau compte' })).toBeNull();
  });

  it('retourne à la connexion si la session est révoquée', async () => {
    localStorage.setItem('pharvo.device', JSON.stringify(DEVICE));
    sessionStorage.setItem('pharvo.session', 'jeton');
    mockApi({
      '/auth/me': { status: 401, body: { code: 'unauthorized', message: 'Session expirée' } },
    });
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Se connecter' })).toBeTruthy();
    expect(sessionStorage.getItem('pharvo.session')).toBeNull();
  });
});
