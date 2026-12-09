import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../session';
import { CustomersScreen } from './Customers';

const AWA = {
  id: 'c1',
  fullName: 'Awa Ndiaye',
  phone: '77 123 45 67',
  address: 'Médina',
  idNumber: null,
  creditLimitXof: 10_000,
  balanceXof: 4_400,
  availableXof: 5_600,
  oldestUnpaidAt: '2026-10-01T10:00:00.000Z',
  overdue: true,
  createdAt: '2026-09-01T10:00:00.000Z',
};
const MODOU = {
  ...AWA,
  id: 'c2',
  fullName: 'Modou Fall',
  balanceXof: 1_000,
  availableXof: 4_000,
  creditLimitXof: 5_000,
  oldestUnpaidAt: '2026-12-01T10:00:00.000Z',
  overdue: false,
};

function renderAs(isOwner: boolean, permissions: { module: string; action: string }[] = []) {
  const calls: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = url.replace(/^\/api/, '');
      calls.push({ url: u, body: init?.body ? JSON.parse(String(init.body)) : null });
      let body: unknown = [];
      if (u.startsWith('/customers?filter=debtors')) body = [AWA, MODOU];
      else if (u.startsWith('/customers?filter=overdue')) body = [AWA];
      else if (u === '/customers/settings') body = { defaultLimitXof: 5000, overdueDays: 30 };
      else if (u === '/customers/c1')
        body = {
          ...AWA,
          entries: [
            {
              id: 'e2',
              kind: 'repayment',
              at: '2026-11-20T10:00:00.000Z',
              amountXof: 2000,
              saleNo: null,
              method: 'wave',
              reference: 'WV-9',
              byName: 'Ibou Diallo',
            },
            {
              id: 'e1',
              kind: 'sale',
              at: '2026-10-01T10:00:00.000Z',
              amountXof: 6400,
              saleNo: 12,
              method: null,
              reference: null,
              byName: 'Ibou Diallo',
            },
          ],
        };
      else if (u === '/customers/c1/credit-limit') body = { ...AWA, creditLimitXof: 15_000 };
      return new Response(JSON.stringify(body), { status: init?.method === 'POST' ? 201 : 200 });
    }),
  );
  render(
    <SessionProvider
      me={{ id: 'u', fullName: 'X', login: 'x', isOwner, mfaEnrolled: true, mfaVerified: true }}
      permissions={{
        isOwner,
        roles: [],
        activeGroups: [],
        permissions: permissions.map((p) => ({ ...p, scope: 'all', limits: {} })) as never,
      }}
      onRefresh={async () => undefined}
      onLogout={async () => undefined}
    >
      <CustomersScreen />
    </SessionProvider>,
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('écran Clients et crédit', () => {
  it('le titulaire voit les dettes, le relevé, et change un plafond avec un motif', async () => {
    const calls = renderAs(true);
    await waitFor(() =>
      expect(
        screen.getByLabelText('Total dû par les clients').textContent!.replace(/\s/g, ' '),
      ).toBe('5 400 F CFA'),
    );
    expect(screen.getAllByText('Awa Ndiaye').length).toBeGreaterThan(0);
    expect(screen.getAllByText('En retard').length).toBeGreaterThan(0);
    expect(((await screen.findByLabelText(/Plafond proposé/)) as HTMLInputElement).value).toBe(
      '5000',
    );

    fireEvent.click(screen.getAllByRole('button', { name: 'Voir le compte' })[0]!);
    expect(await screen.findByText('Vente n° 12 à crédit')).toBeTruthy();
    expect(screen.getByText('Remboursement Wave (WV-9)')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Changer le plafond', hidden: true }));
    fireEvent.change(await screen.findByLabelText(/Plafond de crédit/), {
      target: { value: '15000' },
    });
    const save = screen.getAllByRole('button', { name: 'Enregistrer', hidden: true }).at(-1)!;
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Motif/), { target: { value: 'Cliente fidèle' } });
    fireEvent.click(save);
    await waitFor(() =>
      expect(calls.find((c) => c.url === '/customers/c1/credit-limit')?.body).toEqual({
        creditLimitXof: 15_000,
        reason: 'Cliente fidèle',
      }),
    );
  });

  it('le caissier consulte sans réglages ni changement de plafond', async () => {
    renderAs(false, [
      { module: 'customers', action: 'view' },
      { module: 'customers', action: 'create' },
    ]);
    expect((await screen.findAllByText('Awa Ndiaye')).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Ajouter un client' })).toBeTruthy();
    expect(screen.queryByText('Réglages du crédit')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Voir le compte' })[0]!);
    expect(await screen.findByText('Vente n° 12 à crédit')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Changer le plafond', hidden: true })).toBeNull();
    expect(screen.getByRole('button', { name: 'Modifier la fiche', hidden: true })).toBeTruthy();
  });
});
