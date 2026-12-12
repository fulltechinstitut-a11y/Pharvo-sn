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

const PRICING = {
  discountAboveXof: 1_000,
  discountAbovePct: 10,
  discountReasons: ['Client fidèle', 'Autre'],
  priceChangeAbovePct: 10,
};

const PRICE = {
  id: 'p1',
  status: 'pending',
  productId: 'prod',
  productName: 'Paracétamol 500 mg',
  oldPriceXof: 600,
  newPriceXof: 900,
  variationPct: 50,
  reason: 'Hausse fournisseur',
  requestedById: 'awa',
  requestedByName: 'Awa Diop',
  deviceName: 'Back-office',
  requestedAt: '2026-12-11T10:00:00.000Z',
  decidedByName: null,
  decidedAt: null,
  decisionComment: null,
};

const STOCK = {
  id: 's1',
  status: 'pending',
  movementType: 'breakage',
  amountXof: 12_000,
  reason: 'Carton tombé',
  lines: [
    {
      lotId: 'l1',
      lotNumber: 'SIR-1',
      productName: 'Sirop toux',
      quantity: -6,
      unitPriceXof: 2_000,
    },
  ],
  requestedById: 'awa',
  requestedByName: 'Awa Diop',
  deviceName: 'Back-office',
  requestedAt: '2026-12-12T10:00:00.000Z',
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
      if (url.includes('/pricing/settings')) return new Response(JSON.stringify(PRICING));
      if (url.includes('/pricing/price-changes')) return new Response(JSON.stringify([PRICE]));
      if (url.includes('/stock/adjustments/settings'))
        return new Response(JSON.stringify({ aboveXof: 10_000 }));
      if (url.includes('/stock/adjustment-requests')) return new Response(JSON.stringify([STOCK]));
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

  it('montre un changement de prix en attente et laisse un autre validateur le valider', async () => {
    const calls = setup('fatou', [{ module: 'discount_price', action: 'validate' }]);
    expect(await screen.findByText('Prix · Paracétamol 500 mg')).toBeTruthy();
    expect(screen.getByText('(+50 %)')).toBeTruthy();
    expect(screen.queryByText('Annulations et retours')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Valider' }));
    const dialog = await screen.findByRole('dialog', { hidden: true });
    fireEvent.click(
      Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === 'Valider')!,
    );
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')).toMatchObject({
        url: '/api/pricing/price-changes/p1/decision',
        body: { decision: 'approve' },
      }),
    );
  });

  it('le titulaire règle les seuils de remise et de prix', async () => {
    const calls = setup('owner', [], true);
    const pct = await screen.findByLabelText(
      'Prix : seconde validation au-delà de (% de variation)',
    );
    await waitFor(() => expect((pct as HTMLInputElement).value).toBe('10'));
    fireEvent.change(pct, { target: { value: '15' } });
    fireEvent.click(
      screen.getByRole('button', { name: 'Enregistrer les règles des remises et des prix' }),
    );
    await waitFor(() =>
      expect(
        calls.find((c) => c.url.endsWith('/pricing/settings') && c.method === 'POST'),
      ).toMatchObject({
        body: {
          discountAboveXof: 1_000,
          discountAbovePct: 10,
          priceChangeAbovePct: 15,
          discountReasons: ['Client fidèle', 'Autre'],
        },
      }),
    );
  });

  it('montre une casse en attente et laisse un autre responsable du stock la valider', async () => {
    const calls = setup('ibou', [{ module: 'stock', action: 'validate' }]);
    expect(await screen.findByText('Casse')).toBeTruthy();
    expect(screen.getByText(/-6 × Sirop toux/)).toBeTruthy();
    expect(screen.getAllByText(/^12.000/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Valider' }));
    const dialog = await screen.findByRole('dialog', { hidden: true });
    fireEvent.click(
      Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === 'Valider')!,
    );
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')).toMatchObject({
        url: '/api/stock/adjustment-requests/s1/decision',
        body: { decision: 'approve' },
      }),
    );
  });

  it('le titulaire règle le seuil des régularisations de stock', async () => {
    const calls = setup('owner', [], true);
    const above = await screen.findByLabelText(
      'Seconde validation des régularisations au-delà de (F CFA)',
    );
    await waitFor(() => expect((above as HTMLInputElement).value).toBe('10000'));
    fireEvent.change(above, { target: { value: '25000' } });
    fireEvent.click(
      screen.getByRole('button', { name: 'Enregistrer le seuil des régularisations' }),
    );
    await waitFor(() =>
      expect(
        calls.find((c) => c.url.endsWith('/stock/adjustments/settings') && c.method === 'POST'),
      ).toMatchObject({ body: { aboveXof: 25_000 } }),
    );
  });
});
