import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deviceStore } from '../device';
import { SaleScreen, type SellableProduct } from '../Sale';
import { catalogSnapshot } from './cache';
import { offlineLogin, rememberOfflineLogin } from './credentials';
import { flushOutbox, outboxEntries, queueSale } from './outbox';
import { kv, resetLocalStore } from './store';

const PARA: SellableProduct = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Paracétamol 500 mg',
  presentation: 'Boîte de 16',
  salePriceXof: 600,
  regulatory: { prescriptionRequired: false },
  barcodes: ['6111111111116'],
  stock: { usable: 12 },
};
const AMOX: SellableProduct = {
  ...PARA,
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Amoxicilline 1 g',
  regulatory: { prescriptionRequired: true },
  barcodes: [],
};
const MOUSSA = { id: '11111111-1111-4111-8111-111111111111', fullName: 'Moussa Ba' };

beforeEach(() => resetLocalStore());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  deviceStore.clear();
});

// L'empreinte du PIN est volontairement lente à calculer (150 000 itérations).
describe('connexion hors-ligne', { timeout: 30_000 }, () => {
  const user = { ...MOUSSA, login: 'moussa.ba', isOwner: false };

  it('rouvre la session avec le même code, vérifié sur le poste', async () => {
    await rememberOfflineLogin(user, 'pin', '4826');
    expect(await offlineLogin('Moussa.Ba', 'pin', '4826')).toMatchObject({
      id: MOUSSA.id,
      offline: true,
    });
  });

  it('refuse un code faux, puis bloque après 5 essais', async () => {
    await rememberOfflineLogin(user, 'pin', '4826');
    for (let i = 0; i < 5; i++) {
      await expect(offlineLogin('moussa.ba', 'pin', '0000')).rejects.toThrow(/incorrect/);
    }
    await expect(offlineLogin('moussa.ba', 'pin', '4826')).rejects.toThrow(/Trop de codes/);
  });

  it('refuse un compte jamais connecté ou une connexion trop ancienne', async () => {
    await expect(offlineLogin('inconnu', 'pin', '1234')).rejects.toThrow(/jamais connecté/);
    await rememberOfflineLogin(user, 'pin', '4826');
    await expect(
      offlineLogin('moussa.ba', 'pin', '4826', Date.now() + 8 * 86_400_000),
    ).rejects.toThrow(/plus de 7 jours/);
  });
});

describe('file des ventes hors-ligne', () => {
  const sale = (id: string) => ({
    clientSaleId: id,
    lines: [{ productId: PARA.id, quantity: 1, unitPriceXof: 600 }],
    payments: [{ method: 'cash' as const, amountXof: 600, reference: null }],
    cashTenderedXof: null,
    customerId: null,
    discount: null,
    creditApprover: null,
    prescription: null,
  });

  it('envoie par le poste ; garde conflits et rejets ; sans réseau, rien ne change', async () => {
    deviceStore.set({ id: 'dev-1', secret: 's3cret' });
    const a = await queueSale({
      userId: MOUSSA.id,
      cashierName: 'Moussa Ba',
      totalXof: 600,
      sale: sale(crypto.randomUUID()),
    });
    const b = await queueSale({
      userId: MOUSSA.id,
      cashierName: 'Moussa Ba',
      totalXof: 600,
      sale: sale(crypto.randomUUID()),
    });
    expect([a.localNo, b.localNo]).toEqual([1, 2]);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('offline'))),
    );
    await flushOutbox();
    expect((await outboxEntries()).map((e) => e.status)).toEqual(['local', 'local']);

    const sent: { headers: Record<string, string>; body: { sale: { clientSaleId: string } } }[] =
      [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as { sale: { clientSaleId: string } };
        sent.push({ headers: init.headers as Record<string, string>, body });
        const id = body.sale.clientSaleId;
        return new Response(
          JSON.stringify(
            id === a.id
              ? { status: 'confirmed', saleId: id, saleNo: 41 }
              : {
                  status: 'conflict',
                  saleId: id,
                  code: 'stock_conflict',
                  message: 'Stock insuffisant',
                },
          ),
        );
      }),
    );
    await flushOutbox();
    // Dans l'ordre des ventes, avec l'identité du poste.
    expect(sent.map((s) => s.body.sale.clientSaleId)).toEqual([a.id, b.id]);
    expect(sent[0]!.headers['x-pharvo-device']).toBe('dev-1');
    const byId = new Map((await outboxEntries()).map((e) => [e.id, e]));
    expect(byId.get(a.id)).toMatchObject({ status: 'confirmed', saleNo: 41 });
    expect(byId.get(b.id)).toMatchObject({ status: 'conflict', message: 'Stock insuffisant' });

    // Rien à renvoyer ensuite.
    await flushOutbox();
    expect(sent).toHaveLength(2);
  });

  it('rapporte la décision du back-office sur une vente en conflit', async () => {
    deviceStore.set({ id: 'dev-1', secret: 's3cret' });
    const c = await queueSale({
      userId: MOUSSA.id,
      cashierName: 'Moussa Ba',
      totalXof: 600,
      sale: sale(crypto.randomUUID()),
    });
    let decided = false;
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify(
            decided
              ? { status: 'confirmed', saleId: c.id, saleNo: 77 }
              : {
                  status: 'conflict',
                  saleId: c.id,
                  code: 'stock_conflict',
                  message: 'Stock insuffisant',
                },
          ),
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    await flushOutbox();
    expect((await outboxEntries())[0]).toMatchObject({ status: 'conflict' });

    // Moins de 5 minutes après : pas de nouvelle demande.
    await flushOutbox();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    decided = true;
    const later = Date.now() + 6 * 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    await flushOutbox();
    expect((await outboxEntries())[0]).toMatchObject({
      status: 'confirmed',
      saleNo: 77,
      final: true,
    });
    vi.spyOn(Date, 'now').mockReturnValue(later + 10 * 60_000);
    await flushOutbox();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });
});

describe('vente sans Internet', () => {
  beforeEach(async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('offline'))),
    );
    await kv.set('catalog', { at: '2026-12-12T08:00:00.000Z', products: [PARA, AMOX] });
  });

  it('vend depuis le catalogue gardé et donne un ticket provisoire', async () => {
    render(<SaleScreen seller={MOUSSA} />);
    fireEvent.change(screen.getByLabelText('Produit'), { target: { value: '6111111111116' } });
    fireEvent.submit(screen.getByLabelText('Produit'));
    await waitFor(() => expect(screen.getByLabelText(`Quantité ${PARA.name}`)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Encaisser' }));
    fireEvent.click(screen.getByRole('button', { name: 'Valider la vente' }));

    expect(await screen.findByText(/Vente hors-ligne H-1 gardée sur ce poste/)).toBeTruthy();
    expect(screen.getByText(/Ticket provisoire H-1/)).toBeTruthy();
    const [entry] = await outboxEntries();
    expect(entry).toMatchObject({ status: 'local', userId: MOUSSA.id, totalXof: 600 });
    const snap = await catalogSnapshot();
    expect(snap!.products.find((p) => p.id === PARA.id)!.stock.usable).toBe(11);
  });

  it('refuse un produit sur ordonnance hors-ligne', async () => {
    render(<SaleScreen seller={MOUSSA} />);
    fireEvent.change(screen.getByLabelText('Produit'), { target: { value: 'amox' } });
    fireEvent.click(await screen.findByRole('button', { name: /Amoxicilline/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Encaisser' }));
    fireEvent.click(screen.getByRole('button', { name: 'Valider la vente' }));
    expect(
      await screen.findByText(/produits sur ordonnance ne peuvent pas être vendus/),
    ).toBeTruthy();
    expect(await outboxEntries()).toHaveLength(0);
  });
});
