import type { DashboardView, DrillRow } from '@pharvo/domain';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../session';
import { DashboardScreen, REFRESH_MS } from './Dashboard';

const VIEW: DashboardView = {
  period: {
    kind: 'day',
    day: '2026-12-12',
    firstDay: '2026-12-12',
    lastDay: '2026-12-12',
    from: '2026-12-12T08:00:00.000Z',
    to: '2026-12-13T08:00:00.000Z',
    ongoing: true,
  },
  generatedAt: '2026-12-12T15:04:00.000Z',
  scope: 'all',
  netRevenue: {
    salesCount: 3,
    salesXof: 2_400,
    discountsXof: 0,
    cancelsXof: 600,
    returnsXof: 0,
    netXof: 1_800,
  },
  payments: {
    byMethod: { cash: 1_800, wave: 600, orange_money: 0, card: 0, credit: 0 },
    repaymentsXof: 0,
  },
  cashBalance: {
    sessions: [
      {
        id: 's1',
        drawerName: 'Caisse 1',
        userName: 'Ibou Diallo',
        status: 'open',
        expectedCashXof: 11_200,
      },
    ],
    openExpectedXof: 11_200,
  },
  cashGaps: { count: 0, shortXof: 0, overXof: 0 },
  operations: {
    sales: { count: 3, totalXof: 2_400 },
    cancels: { count: 1, totalXof: 600 },
    returns: { count: 0, totalXof: 0 },
    discounts: { count: 0, totalXof: 0 },
    cashMovements: 0,
    paymentCorrections: 0,
  },
  stockouts: { zero: 1, belowMin: 2 },
  expiring: { soon: 0, expired: 0, warningDays: 90 },
  openIssues: { anomalies: { count: 0, gapXof: 0 }, offlinePending: 1, validationsPending: 0 },
  activity: [
    {
      name: 'Matin',
      groupName: 'Équipe A',
      salesCount: 3,
      salesXof: 2_400,
      authors: ['Ibou Diallo'],
    },
  ],
  notDefinitive: {
    net_revenue: ['Période en cours', '1 vente(s) hors-ligne encaissée(s) non enregistrée(s)'],
  },
};

const ITEMS: DrillRow[] = [
  {
    ref: { kind: 'operation', id: 'op-sale' },
    at: '2026-12-12T09:00:00.000Z',
    label: 'Ticket n° 12',
    detail: null,
    amountXof: 1_200,
    authorName: 'Ibou Diallo',
    deviceName: 'Comptoir 1',
    pending: false,
  },
  {
    ref: { kind: 'offline', id: 'iss-1' },
    at: '2026-12-12T10:00:00.000Z',
    label: 'Vente hors-ligne à résoudre',
    detail: 'Stock insuffisant',
    amountXof: 600,
    authorName: 'Awa Ndiaye',
    deviceName: 'Comptoir 2',
    pending: true,
  },
];

const OPERATION = {
  id: 'op-sale',
  type: 'sale.create',
  label: 'Vente',
  authorName: 'Ibou Diallo',
  deviceName: 'Comptoir 1',
  drawerName: 'Caisse 1',
  localTs: '2026-12-12T09:00:00.000Z',
  serverTs: '2026-12-12T09:00:01.000Z',
  amountXof: 1_200,
  reason: null,
  payload: {},
  linked: null,
  history: [
    {
      id: 'op-cancel',
      label: 'Annulation / retour',
      at: '2026-12-12T11:00:00.000Z',
      authorName: 'Fatou Kane',
      reason: 'Erreur de saisie',
    },
  ],
  sale: {
    saleNo: 12,
    lines: [{ lineNo: 1, productName: 'Paracétamol 500 mg', quantity: 2, lineTotalXof: 1_200 }],
    payments: [{ method: 'cash', amountXof: 1_200, reference: null }],
    discount: null,
  },
};

function setup() {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url);
      if (url.includes('/items')) return new Response(JSON.stringify(ITEMS));
      if (url.includes('/operations/')) return new Response(JSON.stringify(OPERATION));
      return new Response(JSON.stringify(VIEW));
    }),
  );
  render(
    <SessionProvider
      me={{
        id: 'u1',
        fullName: 'X',
        login: 'x',
        isOwner: true,
        mfaEnrolled: true,
        mfaVerified: true,
      }}
      permissions={{ isOwner: true, roles: [], activeGroups: [], permissions: [] as never }}
      onRefresh={async () => undefined}
      onLogout={async () => undefined}
    >
      <DashboardScreen />
    </SessionProvider>,
  );
  return urls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('tableau de bord', () => {
  it('affiche les 9 indicateurs avec formule, période, source, heure et badge', async () => {
    setup();
    await screen.findByText('Chiffre d’affaires net');
    expect(screen.getAllByText('Formule :')).toHaveLength(9);
    expect(screen.getAllByText('Source :')).toHaveLength(9);
    expect(screen.getAllByText('Actualisé à :')).toHaveLength(9);
    // CA net : non définitif (période en cours, vente hors-ligne en attente).
    const ca = screen
      .getByRole('heading', { name: 'Chiffre d’affaires net' })
      .closest('div')!.parentElement!;
    expect(within(ca).getByText('Non définitif')).toBeTruthy();
    expect(within(ca).getByText(/vente\(s\) hors-ligne/)).toBeTruthy();
    expect(within(ca).getByRole('button', { name: /voir le détail/ }).textContent).toMatch(/1.800/);
    // Ruptures : état actuel, définitif.
    const stock = screen.getByRole('heading', { name: 'Ruptures' }).closest('div')!.parentElement!;
    expect(within(stock).getByText('Définitif')).toBeTruthy();
    expect(within(stock).getByText('état actuel')).toBeTruthy();
  });

  it('ouvre un chiffre en trois clics : total, liste, opération et son historique', async () => {
    const urls = setup();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Chiffre d’affaires net : voir le détail' }),
    );
    fireEvent.click(await screen.findByText('Ticket n° 12'));
    expect(await screen.findByText(/Vente · ticket n° 12/)).toBeTruthy();
    expect(screen.getByText('Comptoir 1')).toBeTruthy();
    expect(screen.getByText('2 × Paracétamol 500 mg')).toBeTruthy();
    expect(screen.getByText(/Annulation \/ retour · Fatou Kane/)).toBeTruthy();
    expect(urls.some((u) => u.includes('/dashboard/net_revenue/items?period=day'))).toBe(true);
    expect(urls.some((u) => u.endsWith('/operations/op-sale'))).toBe(true);
    fireEvent.click(screen.getByText('← Retour à la liste'));
    expect(await screen.findByText('Vente hors-ligne à résoudre')).toBeTruthy();
  });

  it('change de période et se met à jour toutes les minutes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const urls = setup();
    await screen.findByText(/Actualisé à .* chaque minute/);
    fireEvent.click(screen.getByRole('tab', { name: '7 journées' }));
    await waitFor(() => expect(urls.some((u) => u.includes('period=week'))).toBe(true));
    const before = urls.filter((u) => u.includes('/dashboard?')).length;
    await act(async () => {
      vi.advanceTimersByTime(REFRESH_MS);
    });
    await waitFor(() =>
      expect(urls.filter((u) => u.includes('/dashboard?')).length).toBe(before + 1),
    );
  });
});
