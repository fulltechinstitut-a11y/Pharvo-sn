import type { OfflineIssueView } from '@pharvo/domain';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../session';
import { OfflineSalesScreen } from './OfflineSales';

const CONFLICT: OfflineIssueView = {
  id: 'i1',
  status: 'conflict',
  code: 'stock_conflict',
  message: 'Stock insuffisant pour « Sirop toux » : 0 disponible(s) hors lots périmés',
  clientCreatedAt: '2026-12-12T09:00:00.000Z',
  receivedAt: '2026-12-12T11:00:00.000Z',
  userId: 'moussa',
  userName: 'Moussa Ba',
  deviceName: 'Comptoir 1',
  totalXof: 2_000,
  cashXof: 2_000,
  payments: [{ method: 'cash', amountXof: 2_000, reference: null }],
  lines: [
    {
      productId: 'p1',
      productName: 'Sirop toux',
      quantity: 1,
      unitPriceXof: 2_000,
      prescriptionRequired: false,
      usableNow: 0,
      shortage: 1,
    },
  ],
  hasDiscount: false,
  origin: { cashSessionId: 's-origin', drawerName: 'Caisse 1', open: true },
  decision: null,
};
const CLOSED: OfflineIssueView = {
  ...CONFLICT,
  id: 'i2',
  status: 'rejected',
  code: 'cash_session_required',
  message: 'Ouvrez votre caisse (fonds initial) avant de vendre',
  lines: [{ ...CONFLICT.lines[0]!, usableNow: 5, shortage: 0 }],
  origin: { cashSessionId: 's-old', drawerName: 'Caisse 2', open: false },
};
const OPEN = [
  { id: 's-origin', drawerName: 'Caisse 1', userName: 'Moussa Ba', deviceName: 'Comptoir 1' },
  { id: 's-other', drawerName: 'Caisse 3', userName: 'Awa Diop', deviceName: 'Comptoir 2' },
];

function setup(userId: string, issues: OfflineIssueView[], validate = true) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(init.body as string) : null,
      });
      if (init?.method === 'POST') return new Response('{}', { status: 200 });
      return new Response(JSON.stringify({ issues, openSessions: OPEN }));
    }),
  );
  render(
    <SessionProvider
      me={{
        id: userId,
        fullName: 'X',
        login: 'x',
        isOwner: false,
        mfaEnrolled: true,
        mfaVerified: true,
      }}
      permissions={{
        isOwner: false,
        roles: [],
        activeGroups: [],
        permissions: [
          {
            module: 'offline_sales',
            action: validate ? 'validate' : 'view',
            scope: 'all',
            limits: {},
          },
        ] as never,
      }}
      onRefresh={async () => undefined}
      onLogout={async () => undefined}
    >
      <OfflineSalesScreen />
    </SessionProvider>,
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const dialogButton = async (name: string) => {
  const dialog = await screen.findByRole('dialog', { hidden: true });
  return Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === name)!;
};

describe('ventes hors-ligne à résoudre', () => {
  it('conflit : montre le manque, régularise et enregistre dans la caisse d’origine', async () => {
    const calls = setup('awa', [CONFLICT]);
    expect(await screen.findByText(/manque 1 \(stock vendable : 0\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Régulariser et enregistrer' }));
    expect(await screen.findByText(/la marchandise a bien été remise/)).toBeTruthy();
    fireEvent.click(await dialogButton('Régulariser et enregistrer'));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')).toMatchObject({
        url: '/api/offline-sales/i1/record',
        body: { cashSessionId: null, note: null },
      }),
    );
  });

  it('caisse d’origine fermée : il faut choisir une caisse ouverte', async () => {
    const calls = setup('awa', [CLOSED]);
    fireEvent.click(await screen.findByRole('button', { name: 'Enregistrer' }));
    const confirm = await dialogButton('Enregistrer');
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Caisse qui reçoit la vente/), {
      target: { value: 's-other' },
    });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')).toMatchObject({
        url: '/api/offline-sales/i2/record',
        body: { cashSessionId: 's-other' },
      }),
    );
  });

  it('rejet : motif obligatoire', async () => {
    const calls = setup('awa', [CONFLICT]);
    fireEvent.click(await screen.findByRole('button', { name: 'Rejeter' }));
    const confirm = await dialogButton('Rejeter');
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Motif du rejet/), {
      target: { value: 'Client remboursé' },
    });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')).toMatchObject({
        url: '/api/offline-sales/i1/reject',
        body: { reason: 'Client remboursé' },
      }),
    );
  });

  it('l’auteur de la vente ne décide pas, ni qui peut seulement consulter', async () => {
    setup('moussa', [CONFLICT]);
    expect(await screen.findByText(/C’est votre vente/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Rejeter' })).toBeNull();
    cleanup();
    setup('awa', [CONFLICT], false);
    expect(await screen.findByText(/Moussa Ba/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Rejeter' })).toBeNull();
  });
});
