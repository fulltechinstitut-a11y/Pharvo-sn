import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReversalDialog } from './Reversal';

const SALE = { id: 's1', saleNo: 12, createdAt: '2026-12-11T09:00:00.000Z', totalXof: 4_200 };
const INFO = {
  saleId: 's1',
  saleNo: 12,
  deadline: '2026-12-18T09:00:00.000Z',
  expired: false,
  reasons: ['Erreur de saisie', 'Autre'],
  lines: [
    { lineNo: 1, productName: 'Doliprane', quantity: 2, unitPriceXof: 600, reversedQuantity: 0 },
    { lineNo: 2, productName: 'Sirop', quantity: 1, unitPriceXof: 3_000, reversedQuantity: 0 },
  ],
};

function mock(result: unknown) {
  const posts: { url: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(init.body as string) });
        return new Response(JSON.stringify(result), { status: 201 });
      }
      if (url.includes('/sales?no=12')) return new Response(JSON.stringify([SALE]));
      if (url.includes('/sales?no=')) return new Response('[]');
      return new Response(JSON.stringify(INFO));
    }),
  );
  return posts;
}

async function findTicket(no: string) {
  fireEvent.change(screen.getByLabelText('Numéro du ticket'), { target: { value: no } });
  fireEvent.click(screen.getByRole('button', { name: 'Retrouver le ticket' }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('annulation et retour au poste', () => {
  it('rend une partie du ticket et dit quoi rendre au client', async () => {
    const posts = mock({ status: 'approved', amountXof: 600, refunds: { cash: 600 } });
    const onDone = vi.fn();
    render(<ReversalDialog onClose={() => undefined} onDone={onDone} />);
    await findTicket('12');
    fireEvent.click(await screen.findByText('Rendre une partie'));
    fireEvent.change(screen.getByLabelText('Quantité rendue : Doliprane'), {
      target: { value: '1' },
    });
    expect(screen.getByLabelText('Montant à rendre').textContent).toMatch(/600/);
    fireEvent.click(screen.getByRole('button', { name: 'Rembourser' }));
    expect(await screen.findByText(/Rendez 600\sF en espèces au client/)).toBeTruthy();
    expect(posts[0]).toMatchObject({
      url: '/api/reversals/sales/s1',
      body: { kind: 'return', lines: [{ lineNo: 1, quantity: 1 }], reason: 'Erreur de saisie' },
    });
    expect(onDone).toHaveBeenCalled();
  });

  it('au-delà du seuil : la demande attend une validation, rien n’est rendu', async () => {
    mock({ status: 'pending', amountXof: 4_200, refunds: { cash: 4_200 } });
    render(<ReversalDialog onClose={() => undefined} onDone={() => undefined} />);
    await findTicket('12');
    fireEvent.click(await screen.findByRole('button', { name: 'Annuler le ticket' }));
    expect(await screen.findByText(/Ne rendez rien au client/)).toBeTruthy();
  });

  it('impose un commentaire pour le motif « Autre » et signale un ticket introuvable', async () => {
    mock({});
    render(<ReversalDialog onClose={() => undefined} onDone={() => undefined} />);
    await findTicket('99');
    expect(await screen.findByText('Ticket n° 99 introuvable')).toBeTruthy();
    await findTicket('12');
    fireEvent.change(await screen.findByLabelText('Motif'), { target: { value: 'Autre' } });
    const button = screen.getByRole('button', { name: 'Annuler le ticket' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Commentaire (obligatoire)'), {
      target: { value: 'Doublon' },
    });
    await waitFor(() => expect(button.disabled).toBe(false));
  });
});
