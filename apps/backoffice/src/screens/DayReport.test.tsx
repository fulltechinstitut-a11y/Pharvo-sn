import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DayReportScreen } from './DayReport';

const HANDOVER = {
  id: 'h1',
  drawerName: 'Caisse 1',
  deviceName: 'Comptoir',
  createdAt: '2026-12-09T14:00:00.000Z',
  fromUserName: 'Moussa Ba',
  toUserName: 'Mame Faye',
  expectedXof: 11_200,
  outgoingCountedXof: 11_000,
  outgoingNote: null,
  incomingCountedXof: 10_500,
  incomingNote: 'Billet de 500 manquant',
  outgoingGapXof: -200,
  countDifferenceXof: -500,
  status: 'reserved',
};

const REPORT = {
  day: '2026-12-09',
  generatedAt: '2026-12-09T18:00:00.000Z',
  sales: {
    count: 3,
    totalXof: 4_800,
    byMethod: { cash: 1_800, wave: 2_000, orange_money: 0, card: 0, credit: 1_000 },
  },
  repayments: {
    count: 1,
    totalXof: 500,
    byMethod: { cash: 500, wave: 0, orange_money: 0, card: 0 },
  },
  sessions: [
    {
      id: 's1',
      drawerName: 'Caisse 1',
      userName: 'Moussa Ba',
      status: 'closed',
      openedAt: '2026-12-09T08:00:00.000Z',
      closedAt: '2026-12-09T14:00:00.000Z',
      openingFloatXof: 10_000,
      closingCountedXof: 11_000,
      closingGapXof: -200,
      endedBy: 'handover',
      totals: { saleCount: 2, salesTotalXof: 1_200, expectedCashXof: 11_200 },
    },
  ],
  handovers: [HANDOVER],
  gaps: { count: 1, totalXof: -200, shortXof: 200, overXof: 0 },
  openNow: { count: 1, expectedCashXof: 10_500 },
  openAnomalies: { count: 2, gapXof: -200 },
  period: { from: '2026-12-09T08:00:00.000Z', to: '2026-12-10T08:00:00.000Z' },
  shifts: [
    {
      name: 'Matin',
      groupName: 'Équipe A',
      from: '2026-12-09T08:00:00.000Z',
      to: '2026-12-09T16:00:00.000Z',
      sales: { count: 2, totalXof: 3_000 },
      handoverCount: 1,
      gaps: { count: 1, totalXof: -200 },
    },
    {
      name: 'Soir',
      groupName: null,
      from: '2026-12-09T16:00:00.000Z',
      to: '2026-12-10T08:00:00.000Z',
      sales: { count: 1, totalXof: 1_800 },
      handoverCount: 0,
      gaps: { count: 0, totalXof: 0 },
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('journée de caisse', () => {
  it('affiche ventes, écarts, sessions et passations du jour choisi', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url);
        return new Response(JSON.stringify(REPORT), { status: 200 });
      }),
    );
    render(<DayReportScreen />);
    await waitFor(() =>
      expect(screen.getByLabelText('Total des ventes').textContent?.replace(/\s/g, ' ')).toBe(
        '4 800 F CFA',
      ),
    );
    expect(screen.getByLabelText('Écarts de caisse').textContent?.replace(/\s/g, ' ')).toContain(
      '200',
    );
    expect(screen.getByText('Passée')).toBeTruthy();
    expect(screen.getByText('Caisse 1 : Moussa Ba → Mame Faye')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('2 écart(s) de caisse à traiter');
    expect(screen.getByText('Acceptée avec réserve')).toBeTruthy();
    expect(screen.getByText(/Billet de 500 manquant/)).toBeTruthy();
    // Journée de caisse en cours demandée au serveur, puis découpée par shift.
    expect(urls[0]!.endsWith('/cash/day-report')).toBe(true);
    expect(screen.getByLabelText('Période du rapport').textContent).toContain('Journée de caisse');
    expect(screen.getByText('Par shift')).toBeTruthy();
    expect(screen.getByText(/08:00 → 16:00 · Équipe A/)).toBeTruthy();
    expect(screen.getByText('Soir')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Jour'), { target: { value: '2026-12-01' } });
    await waitFor(() => expect(urls.at(-1)).toContain('day=2026-12-01'));
  });
});
