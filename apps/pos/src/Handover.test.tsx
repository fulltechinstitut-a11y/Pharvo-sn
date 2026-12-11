import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HandoverDialog, HandoverSummary, type CashSession, type Handover } from './Cash';

const SESSION = {
  id: 's1',
  drawerId: 'd1',
  drawerName: 'Caisse 1',
  status: 'open',
  openedAt: '2026-12-09T08:00:00.000Z',
  openingFloatXof: 10_000,
  closingCountedXof: null,
  closingExpectedXof: null,
  closingGapXof: null,
  totals: {
    saleCount: 1,
    salesTotalXof: 1_200,
    byMethod: { cash: 1_200, wave: 0, orange_money: 0, card: 0, credit: 0 },
    expectedCashXof: 11_200,
  },
} as CashSession;

const RESULT: Handover = {
  id: 'h1',
  drawerName: 'Caisse 1',
  fromUserName: 'Moussa Ba',
  toUserName: 'Mame Faye',
  expectedXof: 11_200,
  outgoingCountedXof: 11_000,
  incomingCountedXof: 10_500,
  incomingNote: 'Billet de 500 manquant',
  outgoingGapXof: -200,
  countDifferenceXof: -500,
  status: 'reserved',
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const CLOSED = {
  closingElectronic: {
    declared: { wave: 1_000, orange_money: 0, card: 0 },
    expected: { wave: 1_200, orange_money: 0, card: 0 },
    gaps: { wave: -200, orange_money: 0, card: 0 },
  },
};

describe('passation de caisse au poste', () => {
  it('le sortant compte, l’entrant recompte ; comptes différents = réserve expliquée', async () => {
    const calls: Record<string, unknown>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(JSON.stringify({ handover: RESULT, closed: CLOSED }), {
          status: 201,
        });
      }),
    );
    const onDone = vi.fn();
    render(<HandoverDialog session={SESSION} onCancel={() => undefined} onDone={onDone} />);
    // Le montant attendu n'est jamais montré pendant le comptage.
    expect(screen.queryByText(/11\s200/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Espèces comptées par vous (F CFA)'), {
      target: { value: '11000' },
    });
    fireEvent.change(screen.getByLabelText('Total Wave'), { target: { value: '1000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Suivant : l’entrant' }));

    expect(screen.getByText('Étape 2 sur 2 : la personne qui prend la caisse')).toBeTruthy();
    expect(screen.queryByText(/11\s000/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Votre identifiant'), {
      target: { value: 'mame.faye' },
    });
    fireEvent.change(screen.getByLabelText('Votre PIN'), { target: { value: '5173' } });
    fireEvent.change(screen.getByLabelText('Espèces recomptées par vous (F CFA)'), {
      target: { value: '10500' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Valider la passation' }));
    expect(screen.getByRole('alert').textContent).toContain('ne correspondent pas');
    expect(calls).toHaveLength(0);

    fireEvent.change(screen.getByLabelText('Motif de la réserve'), {
      target: { value: 'Billet de 500 manquant' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Valider la passation' }));
    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith({
        ...RESULT,
        electronicGaps: CLOSED.closingElectronic.gaps,
      }),
    );
    expect(calls[0]).toMatchObject({
      outgoing: {
        countedXof: 11_000,
        count: null,
        note: null,
        electronic: { wave: 1_000, orange_money: 0, card: 0 },
      },
      incomingUser: { login: 'mame.faye', secret: '5173' },
      incoming: { countedXof: 10_500, count: null, note: 'Billet de 500 manquant' },
    });
  });

  it('affiche le résultat et verrouille le poste', () => {
    const onDone = vi.fn();
    render(
      <HandoverSummary
        handover={{ ...RESULT, electronicGaps: CLOSED.closingElectronic.gaps }}
        onDone={onDone}
      />,
    );
    expect(screen.getByText('Écart Wave')).toBeTruthy();
    expect(screen.getByText('Caisse 1 passée à Mame Faye')).toBeTruthy();
    expect(screen.getByText(/Acceptée avec réserve/)).toBeTruthy();
    expect(screen.getByText('Écart de Moussa Ba')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Terminer et verrouiller le poste' }));
    expect(onDone).toHaveBeenCalled();
  });
});
