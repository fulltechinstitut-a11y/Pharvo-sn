import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

  it('à la première ouverture, le titulaire ajoute l’appareil avec son propre identifiant', async () => {
    const fetchMock = vi.fn(async (url: string) => {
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
          JSON.stringify({ ...cashier, isOwner: true, mfaEnrolled: true, mfaVerified: true }),
        );
      if (url.includes('/auth/permissions'))
        return new Response(
          JSON.stringify({ isOwner: true, roles: [], activeGroups: [], permissions: [] }),
        );
      return new Response(JSON.stringify([]));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    expect(screen.getByRole('heading', { name: 'Ajouter cet appareil' })).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('ex. fatou.sarr'), {
      target: { value: 'fatou.sarr' },
    });
    fireEvent.change(screen.getByPlaceholderText('Votre mot de passe'), {
      target: { value: 'Secret2026x' },
    });
    fireEvent.change(screen.getByPlaceholderText('123456'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter cet appareil et me connecter' }));
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem('pharvo.device')!)).toEqual({
        id: DEVICE.id,
        secret: 'secret-genere',
      }),
    );
    expect(await screen.findByRole('button', { name: 'Postes (appareils)' })).toBeTruthy();
  });

  it('les codes d’un poste préparé à l’avance restent possibles', () => {
    mockApi({});
    render(<App />);
    fireEvent.click(screen.getByText(/J'ai reçu les codes/));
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
