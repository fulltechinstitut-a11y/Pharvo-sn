import { dakarToday } from '@pharvo/domain';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../session';
import type { ReceptionDetail } from '../types';
import { ReceptionDocument } from './ReceptionDocument';
import { SalesRegisterScreen } from './SalesRegister';

const today = dakarToday();
const register = {
  pharmacyName: 'Pharmacie Fictive',
  day: today,
  everyone: true,
  canCancelAll: true,
  entries: [
    {
      id: 'e1',
      customerName: 'Client Fictif',
      customerPhone: '77 000 00 00',
      items: 'Doliprane 500 x2',
      amountXof: 3_000,
      paymentMethod: 'cash',
      saleNo: 12,
      ticketCheck: 'match',
      createdById: 'x',
      createdByName: 'Ibou Diallo',
      createdAt: `${today}T10:00:00.000Z`,
      cancelledAt: null,
      cancelledByName: null,
      cancelReason: null,
    },
  ],
  totals: {
    count: 1,
    totalXof: 3_000,
    byMethod: { cash: 3_000, wave: 0, orange_money: 0, card: 0, credit: 0 },
  },
  sales: { count: 2, netXof: 4_500 },
};

function show(permissions: { module: string; action: string }[]) {
  const posts: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(init.body as string) });
        return new Response('{}');
      }
      if (url.endsWith('/days')) {
        return new Response(JSON.stringify([{ day: today, count: 1, totalXof: 3_000 }]));
      }
      return new Response(JSON.stringify(register));
    }),
  );
  render(
    <SessionProvider
      me={{
        id: 'u',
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
        permissions: permissions.map((p) => ({ ...p, scope: 'all', limits: {} })) as never,
      }}
      onRefresh={async () => undefined}
      onLogout={async () => undefined}
    >
      <SalesRegisterScreen />
    </SessionProvider>,
  );
  return posts;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('registre des ventes', () => {
  it('donne le total du jour, l’écart avec PHARVO, et inscrit une vente', async () => {
    const posts = show([{ module: 'cash_session', action: 'create' }]);
    expect((await screen.findByLabelText('Total du registre')).textContent).toMatch(/3\s000 F/);
    expect(screen.getByLabelText('Différence').textContent).toMatch(/1\s500 F/);
    expect(screen.getAllByText('Ticket 12 vérifié').length).toBeGreaterThan(0);

    const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Inscrire' }));
    submit();
    expect(await screen.findByText('Indiquez les produits vendus')).toBeTruthy();
    const items = screen.getByLabelText('Produits vendus') as HTMLInputElement;
    fireEvent.change(items, { target: { value: 'Vitamine C' } });
    fireEvent.change(screen.getByLabelText('Montant (F CFA)'), { target: { value: '1 500' } });
    fireEvent.change(screen.getByLabelText(/Nom du client/), { target: { value: 'Awa' } });
    fireEvent.change(screen.getByLabelText('Paiement'), { target: { value: 'wave' } });
    submit();
    expect(await screen.findByText('Vente inscrite.')).toBeTruthy();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      url: '/api/sales-register',
      body: {
        day: today,
        customerName: 'Awa',
        items: 'Vitamine C',
        amountXof: 1_500,
        paymentMethod: 'wave',
        saleNo: null,
      },
    });
    // Le formulaire est prêt pour la vente suivante.
    expect(items.value).toBe('');
  });

  it('annule une ligne avec un motif ; sans droit de créer, pas de formulaire', async () => {
    const posts = show([{ module: 'cash_session', action: 'validate' }]);
    const [button] = await screen.findAllByRole('button', { name: 'Annuler' });
    expect(screen.queryByText('Inscrire une vente')).toBeNull();
    fireEvent.click(button!);
    const dialog = document.querySelector('dialog')!;
    fireEvent.change(dialog.querySelector('textarea, input')!, { target: { value: 'Doublon' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Annuler la ligne', hidden: true }));
    await waitFor(() =>
      expect(posts[0]).toEqual({
        url: '/api/sales-register/e1/cancel',
        body: { reason: 'Doublon' },
      }),
    );
  });
});

describe('documents de réception', () => {
  const line = (id: string, price: number | null, received: number, damaged: number) => ({
    id,
    lineNo: 1,
    productId: id,
    productName: `Produit ${id}`,
    productPresentation: null,
    expectedQty: 10,
    receivedQty: received,
    damagedQty: damaged,
    lotNumber: 'L1',
    expiresOn: '2028-01-31',
    purchasePriceXof: price,
    lotId: null,
    gaps: { accepted: received - damaged, shortage: 0, surplus: 0, damaged },
    problems: [],
  });
  const reception = {
    id: 'r1',
    supplierId: 's1',
    supplierName: 'Grossiste Fictif',
    pharmacyName: 'Pharmacie Fictive',
    deliveryRef: 'BL-1',
    documentDate: today,
    notes: null,
    status: 'validated',
    createdByName: 'Awa',
    validatedAt: `${today}T10:00:00.000Z`,
    validatedByName: 'Khady',
    totals: { expected: 20, received: 15, damaged: 1, accepted: 14 },
    lines: [line('A', 1_000, 10, 1), line('B', null, 5, 0)],
  } as unknown as ReceptionDetail;

  it('la facture compte les quantités acceptées et signale un prix manquant', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify([{ id: 's1', phone: '33 000 00 00' }]))),
    );
    const { rerender } = render(
      <ReceptionDocument r={reception} kind="invoice" onBack={() => undefined} />,
    );
    expect(await screen.findByText('33 000 00 00')).toBeTruthy();
    expect(screen.getByLabelText('Total de la facture').textContent).toMatch(/9\s000 F/);
    expect(screen.getByText(/1 produit\(s\) sans prix/)).toBeTruthy();
    expect(screen.queryByText(/PROVISOIRE/)).toBeNull();

    rerender(
      <ReceptionDocument
        r={{ ...reception, status: 'draft' }}
        kind="delivery"
        onBack={() => undefined}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Bordereau de livraison' })).toBeTruthy();
    expect(screen.getByText(/PROVISOIRE/)).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Abîmé' })).toBeTruthy();
  });
});
