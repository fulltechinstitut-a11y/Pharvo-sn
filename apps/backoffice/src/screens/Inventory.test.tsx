import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../session';
import { InventoryScreen } from './Inventory';

const campaign = {
  id: 'c1',
  label: 'Rayon A décembre',
  locations: ['Rayon A'],
  zoneLabel: 'Rayon A',
  status: 'open',
  openedAt: '2026-12-12T09:00:00.000Z',
  openedByName: 'Ndeye Faye',
  closedAt: null,
  closedByName: null,
  comment: null,
  lots: 1,
  counted: 0,
};
const line = {
  lotId: 'l1',
  lotNumber: 'L-A',
  expiresOn: '2027-10-01',
  productId: 'p1',
  productName: 'Sirop A',
  presentation: null,
  location: 'Rayon A',
  countedQty: null,
  countedByName: null,
  countedAt: null,
};

function setup(rights: { action: string }[]) {
  const calls: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, body });
      const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });
      if (url === '/api/inventories') return json([campaign]);
      if (url === '/api/inventories/c1/sheet') return json({ campaign, lines: [line] });
      if (url === '/api/inventories/c1/counts') {
        return json({ ...line, countedQty: 15, countedByName: 'Malick Sarr' });
      }
      if (url === '/api/inventories/c1/review') {
        return json({
          campaign,
          missing: 0,
          gapValueXof: 2000,
          counterIds: ['u2'],
          lines: [
            {
              ...line,
              countedQty: 15,
              countedByName: 'Malick Sarr',
              theoreticalQty: 17,
              currentQty: 17,
              gap: -2,
              applied: -2,
              unitPriceXof: 1000,
              reason: null,
            },
          ],
        });
      }
      return json({});
    }),
  );
  render(
    <SessionProvider
      me={{
        id: 'u1',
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
        permissions: rights.map((r) => ({
          module: 'stock',
          action: r.action,
          scope: 'all',
          limits: {},
        })) as never,
      }}
      onRefresh={async () => undefined}
      onLogout={async () => undefined}
    >
      <InventoryScreen />
    </SessionProvider>,
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('écran Inventaire', () => {
  it('comptage aveugle : saisit une quantité sans voir le stock théorique', async () => {
    const calls = setup([{ action: 'view' }, { action: 'create' }]);
    expect(screen.queryByRole('button', { name: 'Ouvrir un inventaire' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Revoir et valider' })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Compter' }));
    const input = await screen.findByLabelText('Quantité comptée Sirop A lot L-A');
    expect(screen.queryByText('17')).toBeNull();
    fireEvent.change(input, { target: { value: '15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('15')).toBeTruthy();
    expect(calls.find((c) => c.url === '/api/inventories/c1/counts')?.body).toEqual({
      lotId: 'l1',
      quantity: 15,
    });
  });

  it('revue : montre l’écart et envoie son motif à la validation', async () => {
    const calls = setup([{ action: 'view' }, { action: 'validate' }]);
    fireEvent.click(await screen.findByRole('button', { name: 'Revoir et valider' }));
    expect(await screen.findByText('-2')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Motif de l’écart Sirop A lot L-A'), {
      target: { value: 'Deux flacons introuvables' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Valider et régulariser' }));
    await waitFor(() =>
      expect(calls.find((c) => c.url === '/api/inventories/c1/validate')?.body).toEqual({
        reasons: [{ lotId: 'l1', reason: 'Deux flacons introuvables' }],
        comment: null,
      }),
    );
  });
});
