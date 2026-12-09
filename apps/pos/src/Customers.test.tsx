import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RepaymentDialog, type Customer } from './Customers';
import { SaleScreen, type SellableProduct } from './Sale';

const PARA: SellableProduct = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Paracétamol 500 mg',
  presentation: null,
  salePriceXof: 600,
  regulatory: { prescriptionRequired: false },
  barcodes: ['6111111111116'],
  stock: { usable: 12 },
};
const AWA: Customer = {
  id: '44444444-4444-4444-8444-444444444444',
  fullName: 'Awa Ndiaye',
  phone: '77 123 45 67',
  creditLimitXof: 5000,
  balanceXof: 4600,
  availableXof: 400,
  overdue: false,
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

describe('crédit client au poste', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('laisse une part à crédit : choix du client, dépassement validé par un pharmacien', async () => {
    let attempt = 0;
    const calls = mockApi({
      '/catalog/barcodes/6111111111116': () => ({ body: PARA }),
      '/customers': () => ({ body: [AWA] }),
      '/sales': (b) =>
        ++attempt === 1
          ? {
              status: 403,
              body: { code: 'credit_approval_required', message: 'Un pharmacien doit valider' },
            }
          : {
              status: 201,
              body: {
                id: b.clientSaleId,
                saleNo: 9,
                pharmacyName: 'Pharmacie',
                createdAt: '2026-12-09T10:00:00.000Z',
                createdByName: 'Ibou Diallo',
                deviceName: 'Comptoir',
                totalXof: 1200,
                cashTenderedXof: null,
                changeXof: 0,
                prescriptionRef: null,
                prescriptionValidatedByName: null,
                customerName: 'Awa Ndiaye',
                creditApprovedByName: 'Fatou Kane',
                lines: [],
                payments: [
                  { method: 'cash', amountXof: 200, reference: null },
                  { method: 'credit', amountXof: 1000, reference: null },
                ],
              },
            },
    });
    render(<SaleScreen canCredit />);
    const search = screen.getByLabelText('Produit');
    for (let i = 0; i < 2; i++) {
      fireEvent.change(search, { target: { value: '6111111111116' } });
      fireEvent.submit(search);
      await screen.findByLabelText(`Quantité ${PARA.name}`);
    }
    await waitFor(() =>
      expect((screen.getByLabelText(`Quantité ${PARA.name}`) as HTMLInputElement).value).toBe('2'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Encaisser' }));
    fireEvent.change(screen.getByLabelText('Montant Espèces'), { target: { value: '200' } });
    fireEvent.change(screen.getByLabelText('Montant Crédit client'), { target: { value: '1000' } });
    expect(screen.getByText('Choisissez le client pour la part à crédit')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Chercher un client'), { target: { value: 'awa' } });
    fireEvent.click(await screen.findByRole('button', { name: /Awa Ndiaye/ }));
    expect(screen.getByText(/Au-delà du plafond/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Valider la vente' }));
    await screen.findByRole('dialog', { name: 'Validation par un pharmacien' });
    fireEvent.change(screen.getByLabelText('Identifiant du pharmacien'), {
      target: { value: 'fatou.kane' },
    });
    fireEvent.change(screen.getByLabelText('PIN ou mot de passe du pharmacien'), {
      target: { value: '7391' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Accepter le crédit' }));
    expect(await screen.findByText('Vente n° 9 enregistrée.')).toBeTruthy();
    expect(screen.getByText('Client : Awa Ndiaye')).toBeTruthy();
    expect(screen.getByText('Crédit accepté par Fatou Kane')).toBeTruthy();

    const posts = calls.filter((c) => c.path === '/sales');
    expect(posts).toHaveLength(2);
    expect(posts[1]!.body.clientSaleId).toBe(posts[0]!.body.clientSaleId);
    expect(posts[1]!.body).toMatchObject({
      customerId: AWA.id,
      creditApprover: { login: 'fatou.kane', secret: '7391' },
      payments: [
        { method: 'cash', amountXof: 200, reference: null },
        { method: 'credit', amountXof: 1000, reference: null },
      ],
    });
  });

  it('sans le droit, le crédit n’est pas proposé', async () => {
    mockApi({ '/catalog/barcodes/6111111111116': () => ({ body: PARA }) });
    render(<SaleScreen />);
    const search = screen.getByLabelText('Produit');
    fireEvent.change(search, { target: { value: '6111111111116' } });
    fireEvent.submit(search);
    await screen.findByLabelText(`Quantité ${PARA.name}`);
    fireEvent.click(screen.getByRole('button', { name: 'Encaisser' }));
    expect(screen.queryByLabelText('Montant Crédit client')).toBeNull();
  });

  it('encaisse un remboursement et affiche le reste dû', async () => {
    const calls = mockApi({
      [`/customers/${AWA.id}/repayments`]: (b) => ({
        status: 201,
        body: { ...AWA, balanceXof: AWA.balanceXof - Number(b.amountXof) },
      }),
      '/customers': () => ({ body: [AWA] }),
    });
    const onRepaid = vi.fn();
    render(<RepaymentDialog onClose={() => undefined} onRepaid={onRepaid} />);
    fireEvent.change(screen.getByLabelText('Chercher un client'), { target: { value: '771234' } });
    fireEvent.click(await screen.findByRole('button', { name: /Awa Ndiaye/ }));
    const submit = screen.getByRole('button', { name: 'Encaisser le remboursement' });
    fireEvent.change(screen.getByLabelText('Montant remboursé (F CFA)'), {
      target: { value: '5000' },
    });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText('Wave'));
    fireEvent.change(screen.getByLabelText('Montant remboursé (F CFA)'), {
      target: { value: '2000' },
    });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Référence Wave'), { target: { value: 'WV-77' } });
    fireEvent.click(submit);
    expect(await screen.findByText(/Remboursement enregistré/)).toBeTruthy();
    expect(onRepaid).toHaveBeenCalled();
    const post = calls.find((c) => c.path.endsWith('/repayments'))!;
    expect(post.body).toMatchObject({ method: 'wave', amountXof: 2000, reference: 'WV-77' });
  });
});
