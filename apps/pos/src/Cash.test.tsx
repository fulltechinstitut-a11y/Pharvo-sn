import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CashSummary,
  ClosedSummary,
  CloseCashSession,
  OpenCashSession,
  type CashSession,
} from './Cash';

type Route = (body: Record<string, unknown>) => { status?: number; body?: unknown };

function mockApi(routes: Record<string, Route>) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace(/^\/api/, '');
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ path, body });
      const key = Object.keys(routes).find((k) => path === k);
      const r = key
        ? routes[key]!(body)
        : { status: 404, body: { code: 'not_found', message: 'x' } };
      return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
    }),
  );
  return calls;
}

const SESSION: CashSession = {
  id: '44444444-4444-4444-8444-444444444444',
  drawerId: 'd1',
  drawerName: 'Caisse 1',
  status: 'open',
  openedAt: '2026-12-09T08:00:00.000Z',
  openingFloatXof: 20_000,
  closingCountedXof: null,
  closingExpectedXof: null,
  closingGapXof: null,
  totals: {
    saleCount: 2,
    salesTotalXof: 3_000,
    byMethod: { cash: 1_000, wave: 500, orange_money: 0, card: 1_500, credit: 0 },
    repayments: { count: 0, totalXof: 0, byMethod: { cash: 0, wave: 0, orange_money: 0, card: 0 } },
    expectedCashXof: 21_000,
  },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ouverture de caisse', () => {
  it('choisit la seule caisse libre et envoie le fonds détaillé par coupure', async () => {
    const calls = mockApi({
      '/cash/drawers': () => ({
        body: [
          { id: 'd1', name: 'Caisse 1', status: 'available', openSession: null },
          { id: 'd2', name: 'Caisse 2', status: 'available', openSession: { userName: 'Awa' } },
          { id: 'd3', name: 'Caisse 3', status: 'maintenance', openSession: null },
        ],
      }),
      '/cash/sessions': () => ({ status: 201, body: SESSION }),
    });
    const onOpened = vi.fn();
    render(<OpenCashSession onOpened={onOpened} />);

    expect(await screen.findByText('Ouverte par Awa')).toBeTruthy();
    expect(screen.getByText('En maintenance')).toBeTruthy();
    await waitFor(() =>
      expect((screen.getByRole('radio', { name: /Caisse 1/ }) as HTMLInputElement).checked).toBe(
        true,
      ),
    );
    expect((screen.getByRole('radio', { name: /Caisse 2/ }) as HTMLInputElement).disabled).toBe(
      true,
    );

    fireEvent.click(screen.getByLabelText('Détailler par billet et pièce'));
    fireEvent.change(screen.getByLabelText('Nombre : Billet 10 000'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Nombre : Billet 5 000'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Nombre : Pièce 500'), { target: { value: '10' } });
    expect((screen.getByLabelText('Fonds initial (F CFA)') as HTMLInputElement).value).toBe(
      '20000',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Ouvrir ma caisse' }));

    await waitFor(() => expect(onOpened).toHaveBeenCalledWith(SESSION));
    const sent = calls.find((c) => c.path === '/cash/sessions')!.body;
    expect(sent).toMatchObject({
      drawerId: 'd1',
      floatXof: 20_000,
      count: { b10000: 1, b5000: 1, p500: 10 },
    });
    expect(typeof sent.clientSessionId).toBe('string');
  });

  it('demande le fonds initial avant d’ouvrir', async () => {
    mockApi({
      '/cash/drawers': () => ({
        body: [{ id: 'd1', name: 'Caisse 1', status: 'available', openSession: null }],
      }),
    });
    render(<OpenCashSession onOpened={vi.fn()} />);
    await screen.findByText('Libre');
    fireEvent.click(screen.getByRole('button', { name: 'Ouvrir ma caisse' }));
    expect((await screen.findByRole('alert')).textContent).toContain('fonds initial');
  });
});

describe('suivi et fermeture', () => {
  it('affiche les espèces attendues et les encaissements par moyen', () => {
    render(<CashSummary session={SESSION} onClose={vi.fn()} />);
    expect(
      screen.getByLabelText('Espèces attendues dans le tiroir').textContent?.replace(/\s/g, ' '),
    ).toBe('21 000 F');
    expect(screen.getByText('Wave')).toBeTruthy();
    expect(screen.getByText('2 ventes')).toBeTruthy();
  });

  it('ferme sans montrer le montant attendu, puis affiche l’écart', async () => {
    const closed = {
      ...SESSION,
      status: 'closed',
      closingCountedXof: 20_500,
      closingExpectedXof: 21_000,
      closingGapXof: -500,
      closingElectronic: {
        declared: { wave: 500, orange_money: 0, card: 1_000 },
        expected: { wave: 500, orange_money: 0, card: 1_500 },
        gaps: { wave: 0, orange_money: 0, card: -500 },
      },
    };
    const calls = mockApi({
      '/cash/sessions/current/close': () => ({ status: 201, body: closed }),
    });
    const onClosed = vi.fn();
    render(<CloseCashSession session={SESSION} onCancel={vi.fn()} onClosed={onClosed} />);
    expect(screen.queryByText(/21 000/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Espèces comptées (F CFA)'), {
      target: { value: '20500' },
    });
    fireEvent.change(screen.getByLabelText('Total Wave'), { target: { value: '500' } });
    fireEvent.change(screen.getByLabelText('Total Carte bancaire'), { target: { value: '1000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Fermer ma caisse' }));
    await waitFor(() => expect(onClosed).toHaveBeenCalled());
    expect(calls[0]!.body).toEqual({
      countedXof: 20_500,
      count: null,
      note: null,
      electronic: { wave: 500, orange_money: 0, card: 1_000 },
    });

    cleanup();
    render(<ClosedSummary session={closed as CashSession} onDone={vi.fn()} />);
    expect(screen.getAllByText('− 500 F')).toHaveLength(2);
    expect(screen.getByText('Écart Carte bancaire')).toBeTruthy();
    expect(screen.getByText(/Il manque de l’argent/)).toBeTruthy();
  });
});
