import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Root } from '../Root';

const TOKEN = 'j'.repeat(43);

function mockApi(routes: Record<string, { status?: number; body: unknown }>) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace(/^\/api/, '');
      if (init?.body)
        calls.push({ path, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      const r = routes[path] ?? { body: {} };
      return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
    }),
  );
  return calls;
}
const fill = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('liens reçus par e-mail', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.location.hash = '';
  });

  it('activation : nom et adresse préremplis, puis accès direct', async () => {
    window.location.hash = `#/activation?jeton=${TOKEN}`;
    const calls = mockApi({
      '/activation/preview': {
        body: {
          pharmacyName: 'Pharmacie de Sor',
          ownerFullName: 'Awa Diop',
          email: 'awa@exemple.sn',
        },
      },
      '/auth/me': {
        body: {
          id: 'u1',
          fullName: 'Awa Diop',
          login: 'awa.diop',
          isOwner: true,
          mfaEnrolled: false,
          mfaVerified: false,
          mustChangePassword: false,
          email: 'awa@exemple.sn',
        },
      },
      '/auth/mfa/setup': {
        body: { secret: 'JBSWY3DPEHPK3PXP', otpauthUri: 'otpauth://totp/PHARVO:awa.diop?secret=X' },
      },
      '/activation': {
        body: {
          device: { id: 'd1' },
          secret: 's1',
          session: { token: 't1', mfa: 'enrollment_required' },
        },
      },
    });
    render(<Root />);
    const email = (await screen.findByLabelText(/^E-mail/)) as HTMLInputElement;
    expect(email.value).toBe('awa@exemple.sn');
    expect(email.readOnly).toBe(true);
    expect(email.className).not.toContain('bg-white');
    expect(screen.queryByRole('link', { name: 'Inscrire mon officine' })).toBeNull();
    expect((screen.getByLabelText('Prénom') as HTMLInputElement).value).toBe('Awa');
    expect((screen.getByLabelText('Nom') as HTMLInputElement).value).toBe('Diop');

    fill(/^Mot de passe/, 'Officine-2026');
    fill('Confirmer le mot de passe', 'Autre-2026-x');
    fireEvent.click(screen.getByRole('button', { name: 'Activer mon compte' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/différents/);
    fill('Confirmer le mot de passe', 'Officine-2026');
    fireEvent.click(screen.getByRole('button', { name: 'Activer mon compte' }));
    await waitFor(() => expect(sessionStorage.getItem('pharvo.session')).toBe('t1'));
    expect(JSON.parse(localStorage.getItem('pharvo.device')!)).toEqual({ id: 'd1', secret: 's1' });
    expect(calls.at(1)!.body).toMatchObject({ token: TOKEN, firstName: 'Awa', lastName: 'Diop' });
    expect(window.location.hash).not.toContain('jeton');
    // Étape suivante imposée : la double authentification.
    expect(
      await screen.findByRole('heading', { name: 'Activer la double authentification' }),
    ).toBeTruthy();
  });

  it('activation : explique un lien qui n’est plus valable', async () => {
    window.location.hash = `#/activation?jeton=${TOKEN}`;
    mockApi({
      '/activation/preview': {
        status: 410,
        body: { code: 'link_invalid', message: 'Ce lien n’est plus valable' },
      },
    });
    render(<Root />);
    expect((await screen.findByRole('alert')).textContent).toBe('Ce lien n’est plus valable');
    expect(screen.getByText(/demandez un nouveau lien/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Activer mon compte' })).toBeNull();
  });

  it('mot de passe oublié : même message que le compte existe ou non', async () => {
    window.location.hash = '#/mot-de-passe-oublie';
    const calls = mockApi({ '/auth/password-reset': { status: 202, body: { sent: true } } });
    render(<Root />);
    fill('E-mail', 'awa@exemple.sn');
    fireEvent.click(screen.getByRole('button', { name: 'Recevoir un lien' }));
    expect(await screen.findByText(/Si un compte PHARVO utilise/)).toBeTruthy();
    expect(calls[0]!.body).toEqual({ email: 'awa@exemple.sn' });
  });

  it('nouveau mot de passe : enregistré, puis retour à la connexion', async () => {
    window.location.hash = `#/reinitialisation?jeton=${TOKEN}`;
    const calls = mockApi({ '/auth/password-reset/confirm': { body: { access: null } } });
    render(<Root />);
    fill(/^Nouveau mot de passe/, 'Officine-2026');
    fill('Confirmer le mot de passe', 'Officine-2026');
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByRole('heading', { name: 'Mot de passe changé' })).toBeTruthy();
    expect(calls[0]!.body).toMatchObject({ token: TOKEN, password: 'Officine-2026' });
  });

  it('adresse : montre le compte concerné avant de confirmer', async () => {
    window.location.hash = `#/email?jeton=${TOKEN}`;
    const calls = mockApi({
      '/auth/email/preview': {
        body: {
          email: 'ba@exemple.sn',
          fullName: 'Ibrahima Ba',
          pharmacyName: 'Pharmacie du Pont',
        },
      },
      '/auth/email/confirm': { body: { email: 'ba@exemple.sn' } },
    });
    render(<Root />);
    expect(await screen.findByText('Ibrahima Ba')).toBeTruthy();
    expect(calls.some((c) => c.path === '/auth/email/confirm')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Confirmer mon adresse' }));
    expect(await screen.findByRole('heading', { name: 'Adresse confirmée' })).toBeTruthy();
  });
});
