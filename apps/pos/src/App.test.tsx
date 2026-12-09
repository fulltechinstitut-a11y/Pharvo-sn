import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

const DEVICE = { id: '11111111-1111-4111-8111-111111111111', secret: 's' };
const MOUSSA = { id: 'u1', fullName: 'Moussa Fall', login: 'moussa.fall', isOwner: false };

type Handler = (body: Record<string, unknown>) => { status?: number; body?: unknown };

/** API simulée ; enregistre chaque appel pour vérifier le parcours. */
function mockApi(routes: Record<string, Handler>) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace(/^\/api/, '');
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ path, body });
      const r = routes[path]?.(body) ?? {};
      const status = r.status ?? 200;
      return new Response(r.body === undefined ? null : JSON.stringify(r.body), {
        status: status === 204 ? 200 : status,
      });
    }),
  );
  return calls;
}

const okLogin: Handler = (b) =>
  b.pin === '4826'
    ? { body: { token: 'jeton', expiresAt: '', mfa: 'none', user: MOUSSA } }
    : { status: 401, body: { code: 'invalid_credentials', message: 'Identifiants invalides' } };

const permissions: Handler = () => ({
  body: {
    isOwner: false,
    roles: [{ id: 'r', name: 'Caissier' }],
    activeGroups: [{ id: 'g', name: 'Matin', isLead: false }],
    permissions: [{ module: 'sales', action: 'create', scope: 'all', limits: {} }],
  },
});

async function pinLogin(pin: string) {
  fireEvent.change(screen.getByLabelText('Identifiant'), { target: { value: 'moussa.fall' } });
  fireEvent.change(await screen.findByLabelText('PIN'), { target: { value: pin } });
  fireEvent.click(screen.getByRole('button', { name: 'Ouvrir la session' }));
}

describe('Poste de caisse', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('demande l’identité du poste à la première ouverture', () => {
    mockApi({});
    render(<App />);
    expect(screen.getByText('Ajouter ce poste de caisse', { selector: 'h1,h2' })).toBeTruthy();
  });

  it('ouvre la session par PIN et affiche le caissier, ses rôles et son équipe', async () => {
    localStorage.setItem('pharvo.pos.device', JSON.stringify(DEVICE));
    const calls = mockApi({ '/auth/pin-login': okLogin, '/auth/permissions': permissions });
    render(<App />);

    await pinLogin('1111');
    expect(await screen.findByRole('alert')).toBeTruthy();

    await pinLogin('4826');
    expect(await screen.findByText(/Équipe : Matin/)).toBeTruthy();
    expect(screen.getByText('Caissier :')).toBeTruthy();
    const login = calls.find((c) => c.path === '/auth/pin-login' && c.body.pin === '4826')!;
    expect(login.body).toMatchObject({ deviceId: DEVICE.id, login: 'moussa.fall' });
  });

  it('se verrouille seul après inactivité, ferme la session et se déverrouille avec le PIN', async () => {
    localStorage.setItem('pharvo.pos.device', JSON.stringify(DEVICE));
    const calls = mockApi({
      '/auth/pin-login': okLogin,
      '/auth/permissions': permissions,
      '/auth/logout': () => ({ status: 204 }),
    });
    render(<App lockAfterMs={150} />);
    await pinLogin('4826');
    expect(await screen.findByText(/Équipe : Matin/)).toBeTruthy();

    expect(
      await screen.findByRole('heading', { name: 'Poste verrouillé' }, { timeout: 2000 }),
    ).toBeTruthy();
    expect(calls.some((c) => c.path === '/auth/logout')).toBe(true);
    expect(sessionStorage.getItem('pharvo.pos.session')).toBeNull();

    fireEvent.change(screen.getByLabelText('PIN'), { target: { value: '4826' } });
    fireEvent.click(screen.getByRole('button', { name: 'Déverrouiller' }));
    await waitFor(() => expect(screen.getByText('Caissier :')).toBeTruthy());
  });

  it('propose les caissiers récents pour ne pas retaper son identifiant', async () => {
    localStorage.setItem('pharvo.pos.device', JSON.stringify(DEVICE));
    localStorage.setItem(
      'pharvo.pos.recent',
      JSON.stringify([{ login: 'moussa.fall', fullName: 'Moussa Fall' }]),
    );
    mockApi({});
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Moussa Fall/ }));
    expect(screen.getByLabelText('PIN')).toBeTruthy();
  });

  it('explique qu’un poste back-office n’accepte pas le PIN', async () => {
    localStorage.setItem('pharvo.pos.device', JSON.stringify(DEVICE));
    mockApi({
      '/auth/pin-login': () => ({
        status: 403,
        body: {
          code: 'pin_not_allowed_on_device',
          message: 'Connexion par PIN réservée aux postes de caisse',
        },
      }),
    });
    render(<App />);
    await pinLogin('4826');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Poste de caisse/);
  });
});
