import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../session';
import { ValidationsScreen, type ReversalRequest } from './Validations';

const REQUEST: ReversalRequest = {
  id: 'r1',
  status: 'pending',
  kind: 'return',
  saleNo: 42,
  saleAt: '2026-12-11T09:00:00.000Z',
  amountXof: 12_400,
  reason: 'Mauvais produit délivré',
  comment: null,
  lines: [{ lineNo: 1, productName: 'Sirop toux', quantity: 2, amountXof: 12_400 }],
  refunds: { cash: 2_400, wave: 10_000 },
  requestedById: 'moussa',
  requestedByName: 'Moussa Ba',
  deviceName: 'Comptoir 1',
  requestedAt: '2026-12-11T10:00:00.000Z',
  decidedByName: null,
  decidedAt: null,
  decisionComment: null,
};

const SETTINGS = { windowDays: 7, secondApprovalAboveXof: 10_000, reasons: ['Erreur', 'Autre'] };

function setup(userId: string, grants: { module: string; action: string }[], isOwner = false) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(init.body as string) : null,
      });
      if (init?.method === 'POST') return new Response('{}', { status: 201 });
      if (url.includes('/reversals/settings')) return new Response(JSON.stringify(SETTINGS));
      return new Response(JSON.stringify([REQUEST]));
    }),
  );
  render(
    <SessionProvider
      me={{ id: userId, fullName: 'X', login: 'x', isOwner, mfaEnrolled: true, mfaVerified: true }}
      permissions={{
        isOwner,
        roles: [],
        activeGroups: [],
        permissions: grants.map((p) => ({ ...p, scope: 'all', limits: {} })) as never,
      }}
      onRefresh={async () => undefined}
      onLogout={async () => undefined}
    >
      <ValidationsScreen />
    </SessionProvider>,
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('validations en attente', () => {
  it('montre le remboursement par moyen et laisse un validateur valider', async () => {
    const calls = setup('fatou', [{ module: 'cancellation', action: 'validate' }]);
    expect(await screen.findByText('Retour / remboursement · ticket n° 42')).toBeTruthy();
    expect(screen.getByText(/rendus en espèces/)).toBeTruthy();
    expect(screen.getByText(/à rembourser par Wave/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Valider' }));
    const dialog = await screen.findByRole('dialog', { hidden: true });
    fireEvent.click(
      Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === 'Valider')!,
    );
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')).toMatchObject({
        url: '/api/reversals/r1/decision',
        body: { decision: 'approve' },
      }),
    );
  });

  it('exige la raison d’un refus', async () => {
    const calls = setup('fatou', [{ module: 'cancellation', action: 'validate' }]);
    fireEvent.click(await screen.findByRole('button', { name: 'Refuser' }));
    const dialog = await screen.findByRole('dialog', { hidden: true });
    const confirm = Array.from(dialog.querySelectorAll('button')).find(
      (b) => b.textContent === 'Refuser',
    )!;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Raison du refus (obligatoire)'), {
      target: { value: 'Ticket correct' },
    });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
        decision: 'reject',
        comment: 'Ticket correct',
      }),
    );
  });

  it('ne propose pas de valider sa propre demande', async () => {
    setup('moussa', [{ module: 'cancellation', action: 'validate' }]);
    expect(await screen.findByText(/C’est votre demande/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Valider' })).toBeNull();
  });

  it('le titulaire règle délai, seuil et motifs', async () => {
    const calls = setup('owner', [], true);
    const days = await screen.findByLabelText('Délai pour annuler ou rembourser (jours)');
    await waitFor(() => expect((days as HTMLInputElement).value).toBe('7'));
    fireEvent.change(days, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer les règles' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.url.endsWith('/reversals/settings') && c.method === 'POST'),
      ).toMatchObject({
        body: { windowDays: 3, secondApprovalAboveXof: 10_000, reasons: ['Erreur', 'Autre'] },
      }),
    );
  });
});
