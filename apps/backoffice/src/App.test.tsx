import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { Root } from './Root';
import { guessDeviceName } from './screens/Auth';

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

  it('nouvel appareil : e-mail et mot de passe, puis le code à 6 chiffres', async () => {
    const sent: Record<string, unknown>[] = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.body) sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      if (url.includes('/auth/email-login'))
        return new Response(JSON.stringify({ code: 'new_device', message: 'Nouvel appareil' }), {
          status: 403,
        });
      if (url.includes('/auth/enroll-device') && !String(init?.body).includes('"code"'))
        return new Response(JSON.stringify({ code: 'mfa_code_required', message: 'Code' }), {
          status: 403,
        });
      if (url.includes('/auth/enroll-device'))
        return new Response(
          JSON.stringify({
            device: { id: DEVICE.id },
            secret: 'secret-genere',
            session: { token: 'jeton-titulaire', mfa: 'none' },
          }),
        );
      if (url.includes('/auth/me'))
        return new Response(
          JSON.stringify({
            ...cashier,
            isOwner: true,
            mfaEnrolled: true,
            mfaVerified: true,
            email: null,
          }),
        );
      if (url.includes('/auth/permissions'))
        return new Response(
          JSON.stringify({ isOwner: true, roles: [], activeGroups: [], permissions: [] }),
        );
      return new Response(JSON.stringify([]));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Connexion' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Inscrire mon officine' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^E-mail/), { target: { value: 'Fatou@Exemple.sn' } });
    const password = screen.getByLabelText('Mot de passe') as HTMLInputElement;
    fireEvent.change(password, { target: { value: 'Secret2026x' } });
    expect(password.type).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: 'Afficher : Mot de passe' }));
    expect(password.type).toBe('text');
    fireEvent.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByRole('heading', { name: 'Nouvel appareil' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Inscrire mon officine' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Code à 6 chiffres'), { target: { value: '123456' } });
    fireEvent.change(screen.getByLabelText(/^Nom de cet appareil/), {
      target: { value: 'Ordinateur du bureau' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem('pharvo.device')!)).toEqual({
        id: DEVICE.id,
        secret: 'secret-genere',
      }),
    );
    expect(sent[0]).toEqual({ email: 'fatou@exemple.sn', password: 'Secret2026x' });
    expect(sent[1]).not.toHaveProperty('code');
    expect(sent[2]).toMatchObject({
      login: 'fatou@exemple.sn',
      code: '123456',
      deviceName: 'Ordinateur du bureau',
    });
    expect(await screen.findByRole('button', { name: 'Postes (appareils)' })).toBeTruthy();
    // Compte sans adresse : on propose de l'ajouter, sans bloquer.
    expect(screen.getByRole('button', { name: 'Ajouter mon adresse' })).toBeTruthy();
  });

  it('nouvel appareil sans code exigé : e-mail et mot de passe suffisent (ADR-0033)', async () => {
    const owner = { ...cashier, isOwner: true, mfaEnrolled: false, mfaVerified: true };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const json = (body: unknown, status = 200) =>
          new Response(JSON.stringify(body), { status });
        if (url.includes('/auth/email-login'))
          return json({ code: 'new_device', message: '' }, 403);
        if (url.includes('/auth/enroll-device'))
          return json({
            device: { id: DEVICE.id },
            secret: 'secret-genere',
            session: { token: 'jeton-titulaire', mfa: 'none' },
          });
        if (url.includes('/auth/me')) return json(owner);
        if (url.includes('/auth/permissions'))
          return json({ isOwner: true, roles: [], activeGroups: [], permissions: [] });
        return json([]);
      }),
    );
    render(<App />);
    fireEvent.change(await screen.findByLabelText(/^E-mail/), { target: { value: 'a@b.sn' } });
    fireEvent.change(screen.getByLabelText('Mot de passe'), { target: { value: 'Secret2026x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByRole('button', { name: 'Postes (appareils)' })).toBeTruthy();
    expect(JSON.parse(localStorage.getItem('pharvo.device')!).secret).toBe('secret-genere');
  });

  it('propose un nom d’appareil reconnaissable', () => {
    const chrome = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0';
    expect(
      guessDeviceName(`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome} Safari/537.36`),
    ).toBe('Ordinateur Windows · Chrome');
    expect(
      guessDeviceName(
        `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome} Safari/537.36 Edg/140.0`,
      ),
    ).toBe('Ordinateur Windows · Edge');
    expect(
      guessDeviceName(`Mozilla/5.0 (Linux; Android 10; K) ${chrome} Mobile Safari/537.36`),
    ).toBe('Téléphone Android · Chrome');
    expect(
      guessDeviceName(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('Téléphone iPhone · Safari');
    expect(guessDeviceName('inconnu')).toBe('Ordinateur');
  });

  it('l’ancien identifiant reste accepté sur un poste connu', async () => {
    localStorage.setItem('pharvo.device', JSON.stringify(DEVICE));
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/auth/login')) {
          bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return new Response(
            JSON.stringify({ code: 'invalid_credentials', message: 'Identifiants invalides' }),
            { status: 401 },
          );
        }
        return new Response(JSON.stringify({ status: 'ok' }));
      }),
    );
    render(<App />);
    fireEvent.change(await screen.findByLabelText(/^E-mail/), { target: { value: 'fatou.sarr' } });
    fireEvent.change(screen.getByLabelText('Mot de passe'), { target: { value: 'Secret2026x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Identifiants invalides');
    expect(bodies).toEqual([
      { login: 'fatou.sarr', password: 'Secret2026x', deviceId: DEVICE.id, deviceSecret: 's' },
    ]);
  });

  it('les codes d’un poste préparé à l’avance restent possibles', async () => {
    mockApi({});
    render(<App />);
    fireEvent.click(await screen.findByText(/J’ai reçu les codes/));
    expect(screen.getByText('Saisir les codes du poste')).toBeTruthy();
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

  it('impose de remplacer le mot de passe provisoire avant d’entrer (ADR-0017)', async () => {
    localStorage.setItem('pharvo.device', JSON.stringify(DEVICE));
    sessionStorage.setItem('pharvo.session', 'jeton');
    let provisional = true;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/auth/password')) {
        expect(JSON.parse(String(init?.body))).toEqual({
          currentPassword: 'Provisoire2026',
          newPassword: 'MonSecret2026',
        });
        provisional = false;
        return new Response(null, { status: 204 });
      }
      if (url.includes('/auth/me'))
        return new Response(JSON.stringify({ ...cashier, mustChangePassword: provisional }));
      if (url.includes('/auth/permissions'))
        return new Response(
          JSON.stringify({ isOwner: false, roles: [], activeGroups: [], permissions: [] }),
        );
      return new Response(JSON.stringify([]));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    expect(await screen.findByText('Choisissez votre mot de passe')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Mot de passe provisoire'), {
      target: { value: 'Provisoire2026' },
    });
    fireEvent.change(screen.getByLabelText(/^Nouveau mot de passe/), {
      target: { value: 'MonSecret2026' },
    });
    fireEvent.change(screen.getByLabelText('Confirmer le nouveau mot de passe'), {
      target: { value: 'Autre2026xx' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer le nouveau mot de passe' }));
    expect(await screen.findByText('Les deux nouveaux mots de passe sont différents')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Confirmer le nouveau mot de passe'), {
      target: { value: 'MonSecret2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer le nouveau mot de passe' }));
    expect(await screen.findByText(/Bienvenue, Moussa Fall/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Changer mon mot de passe' })).toBeTruthy();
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

  it('ouvre le catalogue avec les alertes, sans création pour un simple lecteur (S4)', async () => {
    localStorage.setItem('pharvo.device', JSON.stringify(DEVICE));
    sessionStorage.setItem('pharvo.session', 'jeton');
    window.location.hash = 'catalog';
    mockApi({
      '/auth/me': cashier,
      '/auth/permissions': {
        isOwner: false,
        roles: [{ id: 'r1', name: 'Vendeur' }],
        activeGroups: [],
        permissions: [{ module: 'stock', action: 'view', scope: 'tenant', limits: {} }],
      },
      '/catalog/families': [],
      '/catalog/aisles': [],
      '/catalog/products': [
        {
          id: 'p1',
          name: 'Paracétamol 500',
          presentation: 'Boîte de 16',
          familyId: null,
          familyName: null,
          salePriceXof: 1250,
          minStock: 10,
          maxStock: null,
          regulatory: { prescriptionRequired: false, list: null, notes: null },
          status: 'active',
          version: 1,
          barcodes: ['4006381333931'],
          stock: { total: 4, usable: 4, expired: 0, expiringSoon: 4, nearestExpiry: '2027-01-15' },
          alerts: { lowStock: true, overStock: false, expiringSoon: true, expired: false },
          updatedAt: '2026-12-01T10:00:00.000Z',
        },
      ],
    });
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Catalogue' })).toBeTruthy();
    expect((await screen.findAllByText('Paracétamol 500')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Stock bas').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/1.250 F CFA/).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Nouveau produit' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Stock et alertes' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Rayon' })).toBeTruthy();
  });

  it('présente les rayons : produits, ruptures, seuils et péremptions, sans gestion pour un lecteur', async () => {
    localStorage.setItem('pharvo.device', JSON.stringify(DEVICE));
    sessionStorage.setItem('pharvo.session', 'jeton');
    window.location.hash = 'aisles';
    mockApi({
      '/auth/me': cashier,
      '/auth/permissions': {
        isOwner: false,
        roles: [{ id: 'r1', name: 'Vendeur' }],
        activeGroups: [],
        permissions: [{ module: 'stock', action: 'view', scope: 'tenant', limits: {} }],
      },
      '/catalog/aisles': [
        {
          id: 'a1',
          name: 'Parapharmacie',
          description: null,
          placement: 'Mur gauche',
          status: 'active',
          productCount: 3,
          createdAt: '2026-12-01T10:00:00.000Z',
          updatedAt: '2026-12-01T10:00:00.000Z',
        },
      ],
      '/catalog/aisles/overview': [
        {
          aisleId: 'a1',
          name: 'Parapharmacie',
          status: 'active',
          products: 3,
          outOfStock: 1,
          belowThreshold: 2,
          expiringSoon: 0,
          expired: 0,
        },
        {
          aisleId: null,
          name: 'Sans rayon',
          status: null,
          products: 5,
          outOfStock: 0,
          belowThreshold: 0,
          expiringSoon: 1,
          expired: 0,
        },
      ],
    });
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Rayons' })).toBeTruthy();
    expect((await screen.findAllByText('Parapharmacie')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Sans rayon').length).toBeGreaterThan(0);
    expect(screen.getByText('Produits en rupture').nextElementSibling?.textContent).toBe('1');
    expect(screen.getByText('Sous le seuil d’alerte').nextElementSibling?.textContent).toBe('2');
    expect(screen.queryByRole('button', { name: 'Nouveau rayon' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Désactiver' })).toBeNull();
  });

  it('liste les réceptions avec leurs écarts ; un réceptionnaire saisit sans valider (S5)', async () => {
    localStorage.setItem('pharvo.device', JSON.stringify(DEVICE));
    sessionStorage.setItem('pharvo.session', 'jeton');
    window.location.hash = 'receptions';
    mockApi({
      '/auth/me': cashier,
      '/auth/permissions': {
        isOwner: false,
        roles: [{ id: 'r1', name: 'Réceptionnaire' }],
        activeGroups: [],
        permissions: [
          { module: 'reception', action: 'view', scope: 'tenant', limits: {} },
          { module: 'reception', action: 'create', scope: 'tenant', limits: {} },
        ],
      },
      '/receptions': [
        {
          id: 'rc1',
          supplierId: 's1',
          supplierName: 'Laborex Sénégal',
          deliveryRef: 'BL-0042',
          documentDate: '2026-12-08',
          notes: null,
          status: 'draft',
          version: 1,
          createdAt: '2026-12-08T09:00:00.000Z',
          createdByName: 'Moussa Fall',
          updatedAt: '2026-12-08T09:00:00.000Z',
          validatedAt: null,
          validatedByName: null,
          validationOperationId: null,
          acceptedValueXof: null,
          cancelledAt: null,
          cancelledByName: null,
          cancelReason: null,
          totals: {
            lines: 2,
            expected: 15,
            received: 13,
            accepted: 12,
            damaged: 1,
            shortage: 2,
            surplus: 0,
            linesWithGap: 2,
            acceptedValueXof: 6000,
            linesWithoutPrice: 0,
          },
        },
      ],
    });
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Réceptions fournisseurs' })).toBeTruthy();
    expect((await screen.findAllByText('Laborex Sénégal')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('2 écarts').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Brouillon').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Nouvelle réception' })).toBeTruthy();
  });

  it('un lien interne (#registre, #rayons…) change vraiment d’écran', async () => {
    localStorage.setItem('pharvo.device', JSON.stringify(DEVICE));
    sessionStorage.setItem('pharvo.session', 'jeton');
    window.location.hash = 'aisles';
    mockApi({
      '/auth/me': cashier,
      '/auth/permissions': {
        isOwner: false,
        roles: [],
        activeGroups: [],
        permissions: [
          { module: 'stock', action: 'view', scope: 'tenant', limits: {} },
          { module: 'cash_session', action: 'create', scope: 'own', limits: {} },
        ],
      },
      '/catalog/aisles': [],
      '/catalog/aisles/overview': [],
      '/sales-register': null,
      '/sales-register/days': [],
    });
    // Dans un navigateur, Root redessine entre deux écouteurs : un écouteur reposé à chaque rendu
    // manquerait l’événement (jsdom ne le reproduit pas). Il ne doit donc jamais être retiré.
    const removed = vi.spyOn(window, 'removeEventListener');
    render(<Root />);
    expect(await screen.findByRole('heading', { name: 'Rayons' })).toBeTruthy();
    window.location.hash = 'register';
    expect(await screen.findByRole('heading', { name: 'Registre des ventes' })).toBeTruthy();
    expect(removed.mock.calls.filter(([type]) => type === 'hashchange')).toEqual([]);
    removed.mockRestore();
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
