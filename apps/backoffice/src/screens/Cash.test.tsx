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
