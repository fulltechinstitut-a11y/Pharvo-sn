import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PaymentCorrectionDialog } from './PaymentCorrection';

const SALE = {
  saleId: 's1',
  saleNo: 12,
  createdAt: '2026-12-12T09:00:00.000Z',
  totalXof: 3_000,
  payments: { cash: 3_000 },
  creditXof: 0,
  blocked: null as string | null,
  reasons: ['Erreur de saisie du moyen', 'Autre'],
};

function mock(sale = SALE) {
  const posts: Record<string, unknown>[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        posts.push(body);
        if (!body.approver && body.fromMethod === 'cash') {
          return new Response(
            JSON.stringify({ code: 'payment_correction_approval_required', message: 'Valider' }),
            { status: 403 },
          );
        }
        return new Response(
          JSON.stringify({ ...body, approvedByName: body.approver ? 'Awa Diop' : null }),
          { status: 201 },
        );
      }
      if (url.includes('/sales?no=12')) return new Response(JSON.stringify([{ id: 's1' }]));
      if (url.includes('/sales?no=')) return new Response('[]');
      return new Response(JSON.stringify(sale));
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

describe('correction du moyen de paiement au poste', () => {
  it('espèces vers Wave : demande la validation d’une autre personne, même correction', async () => {
    const posts = mock();
    const onDone = vi.fn();
    render(<PaymentCorrectionDialog onClose={() => undefined} onDone={onDone} />);
    await findTicket('12');
    expect(await screen.findByText(/une autre personne habilitée devra valider/)).toBeTruthy();
    expect((screen.getByLabelText('Montant à déplacer (F CFA)') as HTMLInputElement).value).toBe(
      '3000',
    );
    const save = screen.getByRole('button', { name: 'Corriger' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true); // référence Wave manquante
    fireEvent.change(screen.getByLabelText('Référence de la transaction Wave'), {
      target: { value: 'WV-1' },
    });
    fireEvent.click(save);
    fireEvent.change(await screen.findByLabelText('Identifiant de la personne qui valide'), {
      target: { value: 'awa.diop' },
    });
    fireEvent.change(screen.getByLabelText('Son PIN ou mot de passe'), {
      target: { value: '1234' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Valider' }));
    expect(await screen.findByText(/Validé par Awa Diop/)).toBeTruthy();
    expect(screen.getByText(/Les espèces attendues baissent/)).toBeTruthy();
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({
      clientCorrectionId: posts[0]!.clientCorrectionId,
      fromMethod: 'cash',
      toMethod: 'wave',
      amountXof: 3_000,
      reference: 'WV-1',
      approver: { login: 'awa.diop' },
    });
    expect(onDone).toHaveBeenCalled();
  });

  it('carte vers espèces : corrigé sans validation', async () => {
    const posts = mock({ ...SALE, payments: { card: 3_000 } as never });
    render(<PaymentCorrectionDialog onClose={() => undefined} onDone={() => undefined} />);
    await findTicket('12');
    await waitFor(() =>
      expect((screen.getByLabelText('Moyen enregistré') as HTMLSelectElement).value).toBe('card'),
    );
    fireEvent.change(screen.getByLabelText('Moyen réel'), { target: { value: 'cash' } });
    fireEvent.click(screen.getByRole('button', { name: 'Corriger' }));
    expect(await screen.findByText(/augmentent de 3\s000\sF/)).toBeTruthy();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ fromMethod: 'card', toMethod: 'cash', approver: null });
  });

  it('dit pourquoi un ticket ne peut pas être corrigé', async () => {
    mock({
      ...SALE,
      blocked: 'Seuls les tickets de votre caisse encore ouverte peuvent être corrigés',
    });
    render(<PaymentCorrectionDialog onClose={() => undefined} onDone={() => undefined} />);
    await findTicket('12');
    expect(await screen.findByText(/caisse encore ouverte/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Corriger' })).toBeNull();
  });
});
