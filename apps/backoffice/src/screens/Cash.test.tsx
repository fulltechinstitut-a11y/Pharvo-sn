import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../session';
import { CashScreen } from './Cash';

const totals = (cash: number) => ({
  saleCount: 2,
  salesTotalXof: 3_000,
  byMethod: { cash, wave: 500, orange_money: 0, card: 1_500 },
  expectedCashXof: 20_000 + cash,
});

const ROUTES: Record<string, unknown> = {
  '/cash/sessions/current': null,
  '/cash/devices': [{ id: 'p1', name: 'Comptoir' }],
  '/cash/anomalies?status=open': [],
  '/cash/handovers?limit=20': [],
  '/cash/sessions?status=open': [
    {
      id: 's1',
      drawerName: 'Caisse 1',
      userName: 'Ibou Diallo',
      deviceName: 'Comptoir',
      status: 'open',
      openedAt: '2026-12-09T08:00:00.000Z',
      openingFloatXof: 20_000,
      closedAt: null,
      closingCountedXof: null,
      closingExpectedXof: null,
      closingGapXof: null,
      closingNote: null,
      totals: totals(1_000),
    },
  ],
  '/cash/sessions?status=closed&limit=20': [
    {
      id: 's0',
      drawerName: 'Caisse 2',
      userName: 'Mame Faye',
      deviceName: 'Comptoir',
      status: 'closed',
      openedAt: '2026-12-08T20:00:00.000Z',
      openingFloatXof: 20_000,
      closedAt: '2026-12-09T07:55:00.000Z',
      closingCountedXof: 20_500,
      closingExpectedXof: 21_000,
      closingGapXof: -500,
      closingNote: 'Pièce manquante',
      totals: totals(1_000),
    },
  ],
  '/cash/drawers': [
    {
      id: 'd1',
      name: 'Caisse 1',
      status: 'available',
      openSession: { userName: 'Ibou Diallo', deviceName: 'Comptoir', openedAt: '' },
    },
    { id: 'd2', name: 'Caisse 2', status: 'maintenance', openSession: null },
    { id: 'd3', name: 'Caisse 3', status: 'available', openSession: null },
  ],
  '/cash/settings': { lockMinutes: 10 },
  '/cash/movements?limit=50': [
    {
      id: 'm1',
      drawerName: 'Caisse 1',
      kind: 'deposit',
      amountXof: 15_000,
      reason: 'Dépôt au coffre',
      comment: null,
      createdByName: 'Ibou Diallo',
      approvedByName: 'Awa Diop',
      deviceName: 'Comptoir',
      createdAt: '2026-12-09T10:00:00.000Z',
    },
  ],
  '/payment-corrections?limit=50': [
    {
      id: 'c1',
      saleNo: 42,
      fromMethod: 'cash',
      toMethod: 'wave',
      amountXof: 3_000,
      reference: 'WV-1',
      reason: 'Erreur de saisie du moyen',
      comment: null,
      createdByName: 'Ibou Diallo',
      approvedByName: 'Awa Diop',
      drawerName: 'Caisse 1',
      createdAt: '2026-12-12T10:00:00.000Z',
    },
  ],
  '/payment-corrections/settings': { reasons: ['Erreur de saisie du moyen', 'Autre'] },
  '/cash/movements/settings': {
    outAboveXof: 5_000,
    reasons: {
      in: ['Apport de monnaie', 'Autre'],
      out: ['Petite dépense', 'Autre'],
      deposit: ['Dépôt au coffre', 'Autre'],
    },
  },
};

function renderAs(isOwner: boolean, permissions: { module: string; action: string }[] = []) {
  const posts: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(init.body as string) });
        return new Response(init.body as string);
      }
      return new Response(JSON.stringify(ROUTES[url.replace(/^\/api/, '')]));
    }),
  );
  render(
    <SessionProvider
      me={{
        id: 'u',
        fullName: 'X',
        login: 'x',
        isOwner,
        mfaEnrolled: true,
        mfaVerified: true,
      }}
      permissions={{
        isOwner,
        roles: [],
        activeGroups: [],
        permissions: permissions.map((p) => ({ ...p, scope: 'all', limits: {} })) as never,
      }}
      onRefresh={async () => undefined}
      onLogout={async () => undefined}
    >
      <CashScreen />
    </SessionProvider>,
  );
  return posts;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('écran Caisses et sessions', () => {
  it('le titulaire voit les sessions, les écarts, les caisses et le délai de verrouillage', async () => {
    renderAs(true);
    expect(await screen.findByText('Caisse 1 · Ibou Diallo')).toBeTruthy();
    expect(screen.getAllByText(/21\s000 F/).length).toBeGreaterThan(0);
    expect(await screen.findByText(/Écart − 500/)).toBeTruthy();
    expect(screen.getByText('« Pièce manquante »')).toBeTruthy();
    expect(await screen.findByText('En maintenance')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ajouter une caisse' })).toBeTruthy();
    expect(
      ((await screen.findByLabelText('Délai (minutes, de 1 à 60)')) as HTMLInputElement).value,
    ).toBe('10');
  });

  it('ouvre sa caisse pour l’appareil où l’on vend', async () => {
    const posts = renderAs(false, [{ module: 'cash_session', action: 'create' }]);
    fireEvent.click(await screen.findByRole('button', { name: 'Ouvrir ma caisse' }));
    // Une seule caisse libre et un seul appareil : déjà choisis.
    await screen.findByRole('option', { name: 'Comptoir', hidden: true });
    fireEvent.change(screen.getByLabelText(/Argent déjà dans le tiroir/), {
      target: { value: '20 000' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ouvrir la caisse', hidden: true }));
    await waitFor(() =>
      expect(posts[0]).toMatchObject({
        url: '/api/cash/sessions',
        body: { drawerId: 'd3', deviceId: 'p1', floatXof: 20_000 },
      }),
    );
  });

  it('ferme sa caisse et montre l’écart', async () => {
    const session = {
      id: 's1',
      drawerName: 'Caisse 1',
      deviceName: 'Comptoir',
      openedAt: '2026-12-09T08:00:00.000Z',
      totals: totals(1_000),
    };
    ROUTES['/cash/sessions/current'] = session;
    try {
      const posts = renderAs(false, [{ module: 'cash_session', action: 'create' }]);
      await screen.findByRole('button', { name: 'Fermer ma caisse' });
      // Sans les droits correspondants, ni mouvement ni passation.
      expect(screen.queryByRole('button', { name: 'Entrée / sortie' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Passer la caisse' })).toBeNull();
      fireEvent.click(await screen.findByRole('button', { name: 'Fermer ma caisse' }));
      fireEvent.click(screen.getByRole('button', { name: 'Fermer la caisse', hidden: true }));
      expect(await screen.findByText(/Indiquez l’argent compté/)).toBeTruthy();
      expect(posts).toHaveLength(0);
      fireEvent.change(screen.getByLabelText(/Argent compté/), { target: { value: '19500' } });
      fireEvent.change(screen.getByLabelText(/Total Wave/), { target: { value: '500' } });
      fireEvent.click(screen.getByRole('button', { name: 'Fermer la caisse', hidden: true }));
      await waitFor(() =>
        expect(posts[0]).toMatchObject({
          url: '/api/cash/sessions/current/close',
          body: { countedXof: 19_500, electronic: { wave: 500, orange_money: 0, card: 0 } },
        }),
      );
    } finally {
      ROUTES['/cash/sessions/current'] = null;
    }
  });

  it('enregistre une sortie et passe la caisse à un collègue', async () => {
    ROUTES['/cash/sessions/current'] = {
      id: 's1',
      drawerName: 'Caisse 1',
      deviceName: 'Comptoir',
      openedAt: '2026-12-09T08:00:00.000Z',
      totals: totals(1_000),
    };
    try {
      const posts = renderAs(false, [
        { module: 'cash_session', action: 'create' },
        { module: 'cash_movement', action: 'create' },
        { module: 'handover', action: 'create' },
      ]);
      fireEvent.click(await screen.findByRole('button', { name: 'Entrée / sortie' }));
      await screen.findByRole('option', { name: 'Petite dépense', hidden: true });
      const save = () =>
        fireEvent.click(screen.getByRole('button', { name: 'Enregistrer', hidden: true }));
      const amount = screen.getByLabelText('Montant (F CFA)');
      fireEvent.change(amount, { target: { value: '99000' } });
      save();
      expect(await screen.findByText(/Il n’y a que 21\s000/)).toBeTruthy();
      fireEvent.change(amount, { target: { value: '2 000' } });
      save();
      await waitFor(() =>
        expect(posts[0]).toMatchObject({
          url: '/api/cash/movements',
          body: { kind: 'out', amountXof: 2_000, reason: 'Petite dépense', approver: null },
        }),
      );

      fireEvent.click(await screen.findByRole('button', { name: 'Passer la caisse' }));
      fireEvent.change(screen.getByLabelText(/Argent compté/), { target: { value: '19000' } });
      fireEvent.click(screen.getByRole('button', { name: 'Suivant', hidden: true }));
      fireEvent.change(screen.getByLabelText('Son identifiant'), { target: { value: 'mame' } });
      fireEvent.change(screen.getByLabelText('Son PIN ou mot de passe'), {
        target: { value: '7391' },
      });
      fireEvent.change(screen.getByLabelText(/Argent recompté/), { target: { value: '18500' } });
      const pass = () =>
        fireEvent.click(screen.getByRole('button', { name: 'Valider la passation', hidden: true }));
      pass();
      // Comptes différents : rien n'est envoyé sans explication.
      expect(await screen.findByText(/Les deux comptes sont différents/)).toBeTruthy();
      expect(posts).toHaveLength(1);
      fireEvent.change(screen.getByLabelText('Explication de la différence'), {
        target: { value: 'Un billet manque' },
      });
      pass();
      await waitFor(() =>
        expect(posts[1]).toMatchObject({
          url: '/api/cash/sessions/current/handover',
          body: {
            outgoing: { countedXof: 19_000 },
            incomingUser: { login: 'mame' },
            incoming: { countedXof: 18_500, note: 'Un billet manque' },
          },
        }),
      );
    } finally {
      ROUTES['/cash/sessions/current'] = null;
    }
  });

  it('le pharmacien consulte sans pouvoir modifier les caisses', async () => {
    renderAs(false, [{ module: 'cash_session', action: 'view' }]);
    expect(await screen.findByText('Caisse 1 · Ibou Diallo')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ajouter une caisse' })).toBeNull();
    expect(screen.queryByText('Verrouillage des postes de caisse')).toBeNull();
  });

  it('montre les mouvements de caisse et laisse le titulaire régler le seuil', async () => {
    const posts = renderAs(true);
    expect(await screen.findByText('Dépôt au coffre')).toBeTruthy();
    expect(screen.getAllByText(/validé par Awa Diop/).length).toBeGreaterThan(0);
    expect(screen.getByText(/−15\s000 F/)).toBeTruthy();
    const above = await screen.findByLabelText(
      'Sortie ou dépôt : seconde validation au-delà de (F CFA)',
    );
    await waitFor(() => expect((above as HTMLInputElement).value).toBe('5000'));
    fireEvent.change(above, { target: { value: '10000' } });
    fireEvent.click(
      screen.getByRole('button', { name: 'Enregistrer les règles des mouvements de caisse' }),
    );
    await waitFor(() =>
      expect(posts.find((p) => p.url === '/api/cash/movements/settings')?.body).toEqual({
        outAboveXof: 10_000,
        reasons: {
          in: ['Apport de monnaie', 'Autre'],
          out: ['Petite dépense', 'Autre'],
          deposit: ['Dépôt au coffre', 'Autre'],
        },
      }),
    );
  });

  it('un validateur des mouvements voit la liste sans les réglages', async () => {
    renderAs(false, [{ module: 'cash_movement', action: 'validate' }]);
    expect(await screen.findByText('Dépôt au coffre')).toBeTruthy();
    expect(screen.queryByText('Règles des entrées et sorties de caisse')).toBeNull();
  });

  it('montre les corrections de moyen de paiement et leurs motifs', async () => {
    const posts = renderAs(true);
    expect(await screen.findByText(/Ticket n° 42 : Espèces → Wave \(réf\. WV-1\)/)).toBeTruthy();
    const reasons = await screen.findByLabelText(/^Motifs de correction proposés/);
    await waitFor(() =>
      expect((reasons as HTMLTextAreaElement).value).toBe('Erreur de saisie du moyen\nAutre'),
    );
    fireEvent.change(reasons, { target: { value: 'Erreur de saisie du moyen\nAutre\nTest' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer les motifs de correction' }));
    await waitFor(() =>
      expect(posts.find((p) => p.url === '/api/payment-corrections/settings')?.body).toEqual({
        reasons: ['Erreur de saisie du moyen', 'Autre', 'Test'],
      }),
    );
  });
});
