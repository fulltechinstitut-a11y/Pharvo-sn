import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminApp } from './Admin';
import { SignupPage } from './Signup';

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

  it('envoie la demande, avec le forfait choisi sur le site, et annonce la vérification', async () => {
    const calls = mockApi({ '/signup': () => ({ status: 201, body: { id: 'x' } }) });
    render(<SignupPage />);
    // Le forfait est rappelé, jamais redemandé ; aucun identifiant à inventer.
    expect(screen.getByText('PHARVO GARDE')).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByLabelText(/Identifiant/)).toBeNull();
    fill('Nom de l’officine', 'Pharmacie de Sor');
    fill('Ville', 'Saint-Louis');
    fill('Adresse', 'Rue 1');
    fill(/Numéro d’autorisation/, 'AUT-1');
    fill('Nom complet', 'Awa Diop');
    fill(/^E-mail/, 'awa@exemple.sn');
    fill('Téléphone', '+221 77 000 00 00');
    fireEvent.click(screen.getByRole('button', { name: 'Envoyer ma demande' }));
    expect(await screen.findByRole('heading', { name: 'Demande envoyée' })).toBeTruthy();
    expect(calls[0]!.body).toMatchObject({
      pharmacyName: 'Pharmacie de Sor',
      licenseNumber: 'AUT-1',
      plan: 'garde',
      address: 'Rue 1',
      website: '',
    });
    expect(calls[0]!.body).not.toHaveProperty('ownerLogin');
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
    fill('Adresse', 'Rue 1');
    fill(/Numéro d’autorisation/, 'AUT-1');
    fill('Nom complet', 'Awa Diop');
    fill(/^E-mail/, 'awa@exemple.sn');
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
  licenseNumber: 'AUT-1',
  plan: 'dispensation',
  message: null,
  status: 'pending',
  createdAt: '2026-12-09T10:00:00.000Z',
  decidedAt: null,
  decidedByName: null,
  decisionReason: null,
  activatedAt: null,
};

describe('administration PHARVO', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('connexion avec double authentification, puis validation d’une demande : un lien part, aucun code n’est affiché', async () => {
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
        body: { emailSent: true },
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
      await screen.findByRole('button', { name: 'Valider et envoyer le lien', hidden: true }),
    );
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe('E-mail envoyé à awa@exemple.sn.'),
    );
    // La session d'administration ne se mélange jamais à celle d'une officine.
    expect(sessionStorage.getItem('pharvo.session')).toBeNull();
  });

  it('demande une information, signale un e-mail non parti et montre l’historique', async () => {
    sessionStorage.setItem('pharvo.platform.session', 'adm');
    const calls = mockApi({
      '/platform/auth/me': () => ({
        body: {
          email: 'a@pharvo.sn',
          fullName: 'Équipe PHARVO',
          mfaVerified: true,
          mfaEnrolled: true,
          mustChangePassword: false,
        },
      }),
      '/platform/signups': () => ({ body: [SIGNUP] }),
      [`/platform/signups/${SIGNUP.id}/request-info`]: () => ({ body: { emailSent: false } }),
      [`/platform/signups/${SIGNUP.id}/history`]: () => ({
        body: [
          {
            event: 'signup.info_requested',
            reason: 'Autorisation illisible',
            createdAt: '2026-12-10T10:00:00.000Z',
            adminName: 'Équipe PHARVO',
          },
        ],
      }),
    });
    render(<AdminApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Demander une information' }));
    fill(/^Motif/, 'Autorisation illisible');
    fireEvent.click(screen.getByRole('button', { name: 'Envoyer la demande', hidden: true }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/n’est pas parti/));
    expect(calls.find((c) => c.path.endsWith('/request-info'))!.body).toEqual({
      reason: 'Autorisation illisible',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Historique' }));
    expect(await screen.findByText('Information demandée')).toBeTruthy();
    expect(screen.getByText('Autorisation illisible')).toBeTruthy();
  });
});
