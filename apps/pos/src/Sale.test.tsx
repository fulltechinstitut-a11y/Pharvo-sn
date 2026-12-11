import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SaleScreen, type SellableProduct } from './Sale';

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
  salePriceXof: 2500,
  regulatory: { prescriptionRequired: true },
  barcodes: [],
};

type Route = (body: Record<string, unknown>) => { status?: number; body?: unknown };

function mockApi(routes: Record<string, Route>) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace(/^\/api/, '');
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ path, body });
      const key = Object.keys(routes).find((k) => path.startsWith(k));
      const r = key
        ? routes[key]!(body)
        : { status: 404, body: { code: 'not_found', message: 'x' } };
      return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
    }),
  );
  return calls;
}

const sold = (body: Record<string, unknown>) => ({
  status: 201,
  body: {
    id: body.clientSaleId,
    saleNo: 7,
    pharmacyName: 'Pharmacie du Fleuve',
    createdAt: '2026-12-09T10:00:00.000Z',
    createdByName: 'Moussa Fall',
    deviceName: 'Comptoir 1',
    totalXof: 1200,
    cashTenderedXof: 2000,
    changeXof: 800,
    prescriptionRef: null,
    prescriptionValidatedByName: null,
    lines: [
      {
        lineNo: 1,
        productName: PARA.name,
        quantity: 2,
        unitPriceXof: 600,
        lineTotalXof: 1200,
        prescriptionRequired: false,
      },
    ],
    payments: [{ method: 'cash', amountXof: 1200, reference: null }],
  },
});

describe('écran de vente', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('scanne un produit, encaisse en espèces, rend la monnaie et affiche le ticket', async () => {
    const calls = mockApi({
      '/catalog/barcodes/6111111111116': () => ({ body: PARA }),
      '/sales': sold,
    });
    render(<SaleScreen />);
    const search = screen.getByLabelText('Produit');
    for (let i = 0; i < 2; i++) {
      fireEvent.change(search, { target: { value: '6111111111116' } });
      fireEvent.submit(search);
      await waitFor(() => expect(screen.getByLabelText(`Quantité ${PARA.name}`)).toBeTruthy());
    }
    await waitFor(() =>
      expect((screen.getByLabelText(`Quantité ${PARA.name}`) as HTMLInputElement).value).toBe('2'),
    );
    expect(screen.getByLabelText('Total à payer').textContent).toMatch(/^1\s200 F$/);

    fireEvent.click(screen.getByRole('button', { name: 'Encaisser' }));
    fireEvent.change(screen.getByLabelText('Espèces remises par le client'), {
      target: { value: '2000' },
    });
    expect(screen.getByLabelText('Monnaie à rendre').textContent).toMatch(/^800 F$/);
    fireEvent.click(screen.getByRole('button', { name: 'Valider la vente' }));

    expect(await screen.findByText('Vente n° 7 enregistrée.')).toBeTruthy();
    const sale = calls.find((c) => c.path === '/sales')!;
    expect(sale.body).toMatchObject({
      lines: [{ productId: PARA.id, quantity: 2, unitPriceXof: 600 }],
      payments: [{ method: 'cash', amountXof: 1200, reference: null }],
      cashTenderedXof: 2000,
    });
    expect(screen.getByRole('button', { name: 'Imprimer le ticket' })).toBeTruthy();
  });

  it('accorde une remise motivée ; au-delà du seuil, une autre personne la valide sur place', async () => {
    let attempt = 0;
    const calls = mockApi({
      '/pricing/settings': () => ({
        body: {
          discountAboveXof: 1000,
          discountAbovePct: 10,
          discountReasons: ['Client fidèle', 'Autre'],
          priceChangeAbovePct: 10,
        },
      }),
      '/catalog/barcodes/6111111111116': () => ({ body: PARA }),
      '/sales': (b) =>
        ++attempt === 1
          ? {
              status: 403,
              body: { code: 'discount_approval_required', message: 'Validation requise' },
            }
          : {
              status: 201,
              body: {
                ...sold(b).body,
                totalXof: 960,
                cashTenderedXof: null,
                changeXof: 0,
                discount: {
                  kind: 'percent',
                  value: 20,
                  grossXof: 1200,
                  amountXof: 240,
                  reason: 'Client fidèle',
                  approvedByName: 'Awa Diop',
                },
                payments: [{ method: 'cash', amountXof: 960, reference: null }],
              },
            },
    });
    render(<SaleScreen canDiscount />);
    const search = screen.getByLabelText('Produit');
    for (let i = 0; i < 2; i++) {
      fireEvent.change(search, { target: { value: '6111111111116' } });
      fireEvent.submit(search);
      await waitFor(() => expect(screen.getByLabelText(`Quantité ${PARA.name}`)).toBeTruthy());
    }
    await waitFor(() =>
      expect((screen.getByLabelText(`Quantité ${PARA.name}`) as HTMLInputElement).value).toBe('2'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Encaisser' }));
    fireEvent.click(screen.getByText('Accorder une remise'));
    fireEvent.change(screen.getByLabelText('Remise en %'), { target: { value: '20' } });
    expect(screen.getByLabelText('Net à payer').textContent).toMatch(/^960 F$/);
    expect(screen.getByText(/au-delà du seuil/)).toBeTruthy();
    await waitFor(() =>
      expect((screen.getByLabelText('Montant Espèces') as HTMLInputElement).value).toBe('960'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Valider la vente' }));

    fireEvent.change(await screen.findByLabelText('Identifiant du pharmacien'), {
      target: { value: 'awa.diop' },
    });
    fireEvent.change(screen.getByLabelText('PIN ou mot de passe du pharmacien'), {
      target: { value: '4826' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Accepter la remise' }));

    expect(await screen.findByText('Vente n° 7 enregistrée.')).toBeTruthy();
    expect(screen.getByText(/avec l’accord de Awa Diop/)).toBeTruthy();
    const posts = calls.filter((c) => c.path === '/sales');
    expect(posts).toHaveLength(2);
    expect(posts[0]!.body.clientSaleId).toBe(posts[1]!.body.clientSaleId);
    expect(posts[1]!.body).toMatchObject({
      payments: [{ method: 'cash', amountXof: 960 }],
      discount: {
        kind: 'percent',
        value: 20,
        reason: 'Client fidèle',
        approver: { login: 'awa.diop', secret: '4826' },
      },
    });
  });

  it('exige une référence Wave et bloque tant que le paiement ne couvre pas le total', async () => {
    mockApi({ '/catalog/barcodes/6111111111116': () => ({ body: PARA }) });
    render(<SaleScreen />);
    const search = screen.getByLabelText('Produit');
    fireEvent.change(search, { target: { value: '6111111111116' } });
    fireEvent.submit(search);
    await screen.findByLabelText(`Quantité ${PARA.name}`);
    fireEvent.click(screen.getByRole('button', { name: 'Encaisser' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tout en Wave' }));
    const validate = screen.getByRole('button', { name: 'Valider la vente' });
    expect((validate as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Référence Wave obligatoire')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Référence Wave'), { target: { value: 'WV-1' } });
    expect((validate as HTMLButtonElement).disabled).toBe(false);
  });

  it('demande la validation d’un pharmacien pour un médicament sur ordonnance, avec le même identifiant de vente', async () => {
    let attempt = 0;
    const calls = mockApi({
      '/catalog/products': () => ({ body: [AMOX] }),
      '/sales': (b) =>
        ++attempt === 1
          ? {
              status: 403,
              body: { code: 'approval_required', message: 'Un pharmacien doit valider' },
            }
          : sold(b),
    });
    render(<SaleScreen />);
    fireEvent.change(screen.getByLabelText('Produit'), { target: { value: 'amox' } });
    fireEvent.click(await screen.findByRole('button', { name: /Amoxicilline/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Encaisser' }));
    fireEvent.click(screen.getByRole('button', { name: 'Valider la vente' }));

    const dialog = await screen.findByRole('dialog', { name: 'Validation par un pharmacien' });
    expect(dialog).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Identifiant du pharmacien'), {
      target: { value: 'awa.ndiaye' },
    });
    fireEvent.change(screen.getByLabelText('PIN ou mot de passe du pharmacien'), {
      target: { value: '7391' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Valider la délivrance' }));
    expect(await screen.findByText('Vente n° 7 enregistrée.')).toBeTruthy();
    const posts = calls.filter((c) => c.path === '/sales');
    expect(posts).toHaveLength(2);
    expect(posts[1]!.body.clientSaleId).toBe(posts[0]!.body.clientSaleId);
    expect(posts[1]!.body.prescription).toEqual({
      reference: null,
      approver: { login: 'awa.ndiaye', secret: '7391' },
    });
  });
});
