import { cleanup, render, screen } from '@testing-library/react';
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
};

function renderAs(isOwner: boolean, permissions: { module: string; action: string }[] = []) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => new Response(JSON.stringify(ROUTES[url.replace(/^\/api/, '')]))),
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
});
