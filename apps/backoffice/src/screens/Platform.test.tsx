import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminApp } from './Admin';
import { SignupPage, suggestLogin } from './Signup';

type Route = (body: Record<string, unknown>) => { status?: number; body?: unknown };

function mockApi(routes: Record<string, Route>) {
  const calls: { path: string; body: Record<string, unknown>; auth: string | null }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace(/^\/api/, '');
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ path, body, auth: headers.authorization ?? null });
      const key = Object.keys(routes).find((k) => path === k || path.startsWith(`${k}?`));
      const r = key ? routes[key]!(body) : { status: 404, body: { message: 'introuvable' } };
      return new Response(r.body === undefined ? null : JSON.stringify(r.body), {
        status: r.status ?? 200,
      });
    }),
  );
  return calls;
}

const fill = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('inscription d’une officine', () => {
  beforeEach(() => {
    window.location.hash = '#/inscription?forfait=garde';
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('propose un identifiant à partir du nom', () => {
    expect(suggestLogin('Aïssatou  Ndiaye-Fall')).toBe('aissatou.ndiaye.fall');
  });

  it('envoie la demande, avec le forfait choisi sur le site, et annonce la vérification', async () => {
    const calls = mockApi({ '/signup': () => ({ status: 201, body: { id: 'x' } }) });
    render(<SignupPage />);
    expect((screen.getByRole('radio', { name: /PHARVO GARDE/ }) as HTMLInputElement).checked).toBe(
      true,
    );
    fill('Nom de l’officine', 'Pharmacie de Sor');
    fill('Ville', 'Saint-Louis');
    fill('Nom complet', 'Awa Diop');
    expect((screen.getByLabelText(/Identifiant de connexion/) as HTMLInputElement).value).toBe(
      'awa.diop',
    );
    fill('E-mail', 'awa@exemple.sn');
    fill('Téléphone', '+221 77 000 00 00');
    fireEvent.click(screen.getByRole('button', { name: 'Envoyer ma demande' }));
    expect(await screen.findByRole('heading', { name: 'Demande envoyée' })).toBeTruthy();
    expect(calls[0]!.body).toMatchObject({
      pharmacyName: 'Pharmacie de Sor',
      ownerLogin: 'awa.diop',
      plan: 'garde',
      address: null,
      website: '',
    });
  });

  it('affiche le refus du serveur', async () => {
    mockApi({
      '/signup': () => ({
        status: 409,
        body: {
          code: 'conflict',
          message: 'Une demande est déjà en cours pour cette adresse e-mail.',
        },
      }),
    });
    render(<SignupPage />);
    fill('Nom de l’officine', 'Pharmacie de Sor');
    fill('Ville', 'Saint-Louis');
    fill('Nom complet', 'Awa Diop');
    fill('E-mail', 'awa@exemple.sn');
    fill('Téléphone', '+221 77 000 00 00');
    fireEvent.click(screen.getByRole('button', { name: 'Envoyer ma demande' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/déjà en cours/);
  });
});

const SIGNUP = {
  id: '11111111-1111-4111-8111-111111111111',
  pharmacyName: 'Pharmacie de Sor',
  city: 'Saint-Louis',
  address: null,
  ownerFullName: 'Awa Diop',
  email: 'awa@exemple.sn',
  phone: '+221 77 000 00 00',
  ownerLogin: 'awa.diop',
  plan: 'dispensation',
  message: null,
  status: 'pending',
  createdAt: '2026-12-09T10:00:00.000Z',
  decidedAt: null,
  decidedByName: null,
  decisionReason: null,
};

describe('administration PHARVO', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('connexion avec double authentification, puis validation d’une demande : accès affichés une fois', async () => {
    let verified = false;
    const calls = mockApi({
      '/platform/auth/login': () => ({ body: { token: 'adm', mfa: 'required' } }),
      '/platform/auth/me': () => ({
        body: {
          email: 'a@pharvo.sn',
          fullName: 'Équipe PHARVO',
          mfaVerified: verified,
          mfaEnrolled: true,
          mustChangePassword: false,
        },
      }),
      '/platform/auth/mfa/verify': () => {
        verified = true;
        return { body: { expiresAt: '' } };
      },
      '/platform/signups': () => ({ body: [SIGNUP] }),
      [`/platform/signups/${SIGNUP.id}/approve`]: () => ({
        body: {
          tenantId: 't',
          ownerLogin: 'awa.diop',
          temporaryPassword: 'Provisoire-123',
          deviceId: 'dev-1',
          deviceSecret: 'secret-du-poste',
          trialEndsAt: '2026-12-24T10:00:00.000Z',
        },
      }),
    });
    render(<AdminApp />);
    fill('E-mail', 'a@pharvo.sn');
    fill('Mot de passe', 'motdepasse-solide');
    fireEvent.click(screen.getByRole('button', { name: 'Se connecter' }));
    await screen.findByLabelText('Code à 6 chiffres');
    fill('Code à 6 chiffres', '123456');
    fireEvent.click(screen.getByRole('button', { name: 'Valider' }));

    expect(await screen.findByText('Pharmacie de Sor')).toBeTruthy();
    expect(calls.find((c) => c.path.startsWith('/platform/signups'))!.auth).toBe('Bearer adm');
    fireEvent.click(screen.getByRole('button', { name: 'Valider' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Valider et créer l’officine', hidden: true }),
    );
    await waitFor(() => expect(screen.getByText(/qu’une seule fois/)).toBeTruthy());
    expect(screen.getByText(/Mot de passe provisoire : Provisoire-123/)).toBeTruthy();
    expect(screen.getByText(/Secret du poste : secret-du-poste/)).toBeTruthy();
    // La session d'administration ne se mélange jamais à celle d'une officine.
    expect(sessionStorage.getItem('pharvo.session')).toBeNull();
  });
});
