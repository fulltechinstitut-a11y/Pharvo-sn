import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CashMovementDialog } from './CashMovement';

const SETTINGS = {
  outAboveXof: 5_000,
  reasons: {
    in: ['Apport de monnaie', 'Autre'],
    out: ['Petite dépense', 'Autre'],
    deposit: ['Dépôt au coffre', 'Autre'],
  },
};

function mock() {
  const posts: Record<string, unknown>[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        posts.push(body);
        if (!body.approver && (body.amountXof as number) > 5_000 && body.kind !== 'in') {
          return new Response(
            JSON.stringify({ code: 'cash_movement_approval_required', message: 'Seuil' }),
            { status: 403 },
          );
        }
        return new Response(
          JSON.stringify({
            id: body.clientMovementId,
            kind: body.kind,
            amountXof: body.amountXof,
            reason: body.reason,
            approvedByName: body.approver ? 'Awa Diop' : null,
          }),
          { status: 201 },
        );
      }
      return new Response(JSON.stringify(SETTINGS));
    }),
  );
  return posts;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('entrée / sortie de caisse au poste', () => {
  it('enregistre une petite sortie sans validation', async () => {
    const posts = mock();
    const onDone = vi.fn();
    render(<CashMovementDialog availableXof={40_000} onClose={() => undefined} onDone={onDone} />);
    await waitFor(() =>
      expect((screen.getByLabelText('Motif') as HTMLSelectElement).value).toBe('Petite dépense'),
    );
    fireEvent.change(screen.getByLabelText('Montant (F CFA)'), { target: { value: '2000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText(/Sortie de 2\s000\sF enregistrée/)).toBeTruthy();
    expect(posts[0]).toMatchObject({ kind: 'out', amountXof: 2_000, approver: null });
    expect(onDone).toHaveBeenCalled();
  });

  it('au-delà du seuil, demande les identifiants d’une autre personne avec le même mouvement', async () => {
    const posts = mock();
    render(
      <CashMovementDialog
        availableXof={40_000}
        onClose={() => undefined}
        onDone={() => undefined}
      />,
    );
    fireEvent.click(await screen.findByText('Dépôt (coffre ou banque)'));
    await waitFor(() =>
      expect((screen.getByLabelText('Motif') as HTMLSelectElement).value).toBe('Dépôt au coffre'),
    );
    fireEvent.change(screen.getByLabelText('Montant (F CFA)'), { target: { value: '15000' } });
    expect(screen.getByText(/une autre personne habilitée devra valider/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    fireEvent.change(await screen.findByLabelText('Identifiant de la personne qui valide'), {
      target: { value: 'awa.diop' },
    });
    fireEvent.change(screen.getByLabelText('Son PIN ou mot de passe'), {
      target: { value: '1234' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Valider' }));
    expect(await screen.findByText(/Validée par Awa Diop/)).toBeTruthy();
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({
      clientMovementId: posts[0]!.clientMovementId,
      kind: 'deposit',
      amountXof: 15_000,
      approver: { login: 'awa.diop' },
    });
  });

  it('refuse une sortie plus grande que la caisse et « Autre » sans commentaire', async () => {
    mock();
    render(
      <CashMovementDialog
        availableXof={1_000}
        onClose={() => undefined}
        onDone={() => undefined}
      />,
    );
    await waitFor(() =>
      expect((screen.getByLabelText('Motif') as HTMLSelectElement).value).toBe('Petite dépense'),
    );
    fireEvent.change(screen.getByLabelText('Montant (F CFA)'), { target: { value: '2000' } });
    const save = screen.getByRole('button', { name: 'Enregistrer' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(screen.getByText(/Il n’y a que 1\s000\sF/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Montant (F CFA)'), { target: { value: '500' } });
    fireEvent.change(screen.getByLabelText('Motif'), { target: { value: 'Autre' } });
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Commentaire/), { target: { value: 'Pain' } });
    expect(save.disabled).toBe(false);
  });
});
