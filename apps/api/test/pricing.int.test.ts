/**
 * Tests d'intégration des remises et changements de prix (S9, ADR-0019) : API HTTP complète
 * contre PostgreSQL. Ignorés si DATABASE_URL n'est pas défini ; toujours exécutés en CI.
 */
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { dakarToday } from '@pharvo/domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { BootstrapService, type BootstrapResult } from '../src/identity/bootstrap.service';
import { DatabaseService } from '../src/database/database.service';
import { currentTotp } from '../src/identity/secrets';
import { acceptGivenPasswords } from './helpers';

const hasDb = Boolean(process.env.DATABASE_URL);

type Body = Record<string, unknown> & { code?: string; message?: string };
interface Res {
  status: number;
  body: Body & Body[];
}

interface SaleView {
  id: string;
  totalXof: number;
  discount: {
    grossXof: number;
    amountXof: number;
    reason: string;
    grantedByName: string;
    approvedByName: string | null;
  } | null;
}

describe.skipIf(!hasDb)('remises et prix (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let a: BootstrapResult;
  let owner: string;
  let cashier: string;
  let pharmacist: string;
  let helper: string;
  let product: { id: string };

  const realNow = Date.now.bind(Date);
  let offset = 0;

  async function call(
    method: 'GET' | 'POST',
    url: string,
    body?: unknown,
    token?: string,
  ): Promise<Res> {
    const res = await app.inject({
      method,
      url: `/api${url}`,
      payload: body === undefined ? undefined : (body as Record<string, unknown>),
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    return {
      status: res.statusCode,
      body: res.body ? (res.json() as Res['body']) : ({} as Res['body']),
    };
  }

  const PASSWORD = 'Equipe2026x';
  const login = async (l: string) =>
    (
      await call('POST', '/auth/login', {
        deviceId: a.device.id,
        deviceSecret: a.device.secret,
        login: l,
        password: PASSWORD,
      })
    ).body.token as string;

  async function employee(l: string, fullName: string, roleId: string) {
    const created = await call(
      'POST',
      '/users',
      { fullName, login: l, password: PASSWORD, pin: '4826' },
      owner,
    );
    expect(created.status).toBe(201);
    expect(
      (await call('POST', `/roles/${roleId}/assign`, { userId: created.body.id }, owner)).status,
    ).toBe(201);
    return login(l);
  }

  async function role(name: string, permissions: Record<string, unknown>[]) {
    const r = await call('POST', '/roles', { name, permissions }, owner);
    expect(r.status).toBe(201);
    return r.body.id as string;
  }

  /** Vente de `qty` boîtes à 600 F, payée en espèces pour le net. */
  const sell = (
    token: string,
    qty: number,
    discount: Record<string, unknown> | null,
    net: number,
  ) =>
    call(
      'POST',
      '/sales',
      {
        clientSaleId: randomUUID(),
        lines: [{ productId: product.id, quantity: qty, unitPriceXof: 600 }],
        payments: [{ method: 'cash', amountXof: net }],
        discount,
      },
      token,
    );

  const productInput = (salePriceXof: number, name = 'Paracétamol 500 mg') => ({
    name,
    salePriceXof,
    regulatory: { prescriptionRequired: false },
  });

  beforeAll(async () => {
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    await app.init();
    acceptGivenPasswords(app);
    await app.getHttpAdapter().getInstance().ready();
    a = await app.get(BootstrapService).bootstrap({
      pharmacyName: 'Pharmacie des Almadies (test S9 remises)',
      ownerFullName: 'Khady Sow',
      ownerLogin: 'khady.sow',
    });
    owner = (
      await call('POST', '/auth/login', {
        deviceId: a.device.id,
        deviceSecret: a.device.secret,
        login: a.owner.login,
        password: a.owner.temporaryPassword,
      })
    ).body.token as string;
    const secret = (await call('POST', '/auth/mfa/setup', undefined, owner)).body.secret as string;
    offset += 30_000;
    await call('POST', '/auth/mfa/activate', { code: currentTotp(secret, Date.now()) }, owner);

    const roles = (await call('GET', '/roles', undefined, owner)).body as unknown as {
      id: string;
      templateKey: string | null;
    }[];
    cashier = await employee(
      'moussa.ba',
      'Moussa Ba',
      roles.find((r) => r.templateKey === 'cashier')!.id,
    );
    pharmacist = await employee(
      'awa.diop',
      'Awa Diop',
      await role('Pharmacienne remises et prix', [
        { module: 'sales', action: 'create' },
        { module: 'sales', action: 'view' },
        { module: 'cash_session', action: 'create', scope: 'own' },
        { module: 'stock', action: 'view' },
        { module: 'stock', action: 'configure' },
        { module: 'discount_price', action: 'validate', limits: { maxAmountXof: 5_000 } },
      ]),
    );
    helper = await employee(
      'ndeye.fall',
      'Ndeye Fall',
      await role('Aide sans remise', [
        { module: 'sales', action: 'create' },
        { module: 'cash_session', action: 'create', scope: 'own' },
      ]),
    );

    for (const name of ['Caisse 2', 'Caisse 3']) {
      expect((await call('POST', '/cash/drawers', { name }, owner)).status).toBe(201);
    }
    const drawers = (await call('GET', '/cash/drawers', undefined, owner)).body as unknown as {
      id: string;
      name: string;
    }[];
    for (const [token, name] of [
      [cashier, 'Caisse 1'],
      [pharmacist, 'Caisse 2'],
      [helper, 'Caisse 3'],
    ] as const) {
      const opened = await call(
        'POST',
        '/cash/sessions',
        {
          clientSessionId: randomUUID(),
          drawerId: drawers.find((d) => d.name === name)!.id,
          floatXof: 10_000,
        },
        token,
      );
      expect(opened.status).toBe(201);
    }

    const p = await call('POST', '/catalog/products', productInput(600), owner);
    expect(p.status).toBe(201);
    product = p.body as unknown as { id: string };
    const d = new Date(`${dakarToday()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 300);
    expect(
      (
        await call(
          'POST',
          '/stock/lots',
          {
            productId: product.id,
            lotNumber: 'PARA-9',
            expiresOn: d.toISOString().slice(0, 10),
            openingQuantity: 200,
          },
          owner,
        )
      ).status,
    ).toBe(201);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
  });

  it('expose les réglages par défaut au poste ; seul le paramétrage les change', async () => {
    const s = await call('GET', '/pricing/settings', undefined, cashier);
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({
      discountAboveXof: 1_000,
      discountAbovePct: 10,
      priceChangeAbovePct: 10,
    });
    expect((await call('POST', '/pricing/settings', s.body, cashier)).status).toBe(403);
    expect((await call('POST', '/pricing/settings', s.body, owner)).status).toBe(201);
  });

  it('sous le seuil : le caissier accorde seul une remise motivée ; le ticket est net', async () => {
    // 10 × 600 = 6 000 F ; 5 % = 300 F.
    const r = await sell(
      cashier,
      10,
      { kind: 'percent', value: 5, reason: 'Client fidèle' },
      5_700,
    );
    expect(r.status).toBe(201);
    const sale = r.body as unknown as SaleView;
    expect(sale.totalXof).toBe(5_700);
    expect(sale.discount).toMatchObject({
      grossXof: 6_000,
      amountXof: 300,
      grantedByName: 'Moussa Ba',
      approvedByName: null,
    });
    // Le paiement doit couvrir le net, pas le brut.
    expect(
      (await sell(cashier, 10, { kind: 'percent', value: 5, reason: 'Client fidèle' }, 6_000))
        .status,
    ).toBe(400);
    expect(
      (await sell(cashier, 1, { kind: 'amount', value: 50, reason: 'Je veux' }, 550)).status,
    ).toBe(400);
  });

  it('au-delà du seuil : une autre personne habilitée valide sur place, jamais le vendeur', async () => {
    // 15 % de 6 000 = 900 F : sous 1 000 F mais au-delà de 10 %.
    const discount = { kind: 'percent', value: 15, reason: 'Geste commercial' };
    const missing = await sell(cashier, 10, discount, 5_100);
    expect(missing.status).toBe(403);
    expect(missing.body.code).toBe('discount_approval_required');

    // La pharmacienne ne valide pas sa propre remise, même habilitée.
    const own = await sell(pharmacist, 10, discount, 5_100);
    expect(own.body.code).toBe('discount_approval_required');
    const self = await sell(
      pharmacist,
      10,
      { ...discount, approver: { login: 'awa.diop', secret: '4826' } },
      5_100,
    );
    expect(self.status).toBe(403);
    expect(self.body.message).toMatch(/autre personne/);

    // Un caissier n'est pas habilité à valider.
    const wrong = await sell(
      pharmacist,
      10,
      { ...discount, approver: { login: 'moussa.ba', secret: '4826' } },
      5_100,
    );
    expect(wrong.status).toBe(403);

    const ok = await sell(
      cashier,
      10,
      { ...discount, approver: { login: 'awa.diop', secret: '4826' } },
      5_100,
    );
    expect(ok.status).toBe(201);
    expect((ok.body as unknown as SaleView).discount).toMatchObject({
      amountXof: 900,
      approvedByName: 'Awa Diop',
    });

    // Plafond du validateur : 5 000 F au plus.
    const tooBig = await sell(
      cashier,
      20,
      {
        kind: 'amount',
        value: 6_000,
        reason: 'Geste commercial',
        approver: { login: 'awa.diop', secret: '4826' },
      },
      6_000,
    );
    expect(tooBig.status).toBe(403);
  });

  it('sans droit de remise : refusé et journalisé', async () => {
    const r = await sell(helper, 1, { kind: 'amount', value: 50, reason: 'Arrondi' }, 550);
    expect(r.status).toBe(403);
  });

  it('un retour sur ticket remisé rend au prorata ; le dernier retour solde le ticket', async () => {
    // 10 × 600 = 6 000 F ; 10 % = 600 F ; net 5 400 F.
    const r = await sell(
      cashier,
      10,
      { kind: 'percent', value: 10, reason: 'Client fidèle' },
      5_400,
    );
    expect(r.status).toBe(201);
    const saleId = (r.body as unknown as SaleView).id;
    const ask = (quantity: number) =>
      call(
        'POST',
        `/reversals/sales/${saleId}`,
        {
          clientRequestId: randomUUID(),
          kind: 'return',
          lines: [{ lineNo: 1, quantity }],
          reason: 'Erreur de saisie',
        },
        cashier,
      );
    const first = await ask(1);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ amountXof: 540, refunds: { cash: 540 } });
    const rest = await ask(9);
    expect(rest.status).toBe(201);
    expect(rest.body).toMatchObject({ amountXof: 4_860 });
  });

  it('change un prix : directement sous le seuil, en attente au-delà ; historique', async () => {
    // +5 % : appliqué tout de suite.
    const small = await call(
      'POST',
      `/catalog/products/${product.id}`,
      { product: productInput(630), reason: 'Nouveau tarif grossiste' },
      pharmacist,
    );
    expect(small.status).toBe(200);
    expect(small.body).toMatchObject({ salePriceXof: 630, pendingPriceChange: null });

    // +50 % : le nom change, le prix attend une validation.
    const big = await call(
      'POST',
      `/catalog/products/${product.id}`,
      {
        product: productInput(945, 'Paracétamol 500 mg boîte de 16'),
        reason: 'Hausse fournisseur',
      },
      pharmacist,
    );
    expect(big.status).toBe(200);
    expect(big.body).toMatchObject({
      name: 'Paracétamol 500 mg boîte de 16',
      salePriceXof: 630,
      pendingPriceChange: { newPriceXof: 945 },
    });
    const again = await call(
      'POST',
      `/catalog/products/${product.id}`,
      { product: productInput(1_000, 'Paracétamol 500 mg boîte de 16'), reason: 'Autre hausse' },
      pharmacist,
    );
    expect(again.status).toBe(409);

    const queue = (
      await call('GET', '/pricing/price-changes?status=pending', undefined, pharmacist)
    ).body as unknown as {
      id: string;
      oldPriceXof: number;
      newPriceXof: number;
      variationPct: number;
    }[];
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ oldPriceXof: 630, newPriceXof: 945, variationPct: 50 });
    const requestId = queue[0]!.id;

    // Le caissier ne voit pas la file ; la demandeuse ne valide pas sa propre demande.
    expect((await call('GET', '/pricing/price-changes', undefined, cashier)).status).toBe(403);
    expect(
      (
        await call(
          'POST',
          `/pricing/price-changes/${requestId}/decision`,
          { decision: 'approve' },
          pharmacist,
        )
      ).status,
    ).toBe(403);

    const ok = await call(
      'POST',
      `/pricing/price-changes/${requestId}/decision`,
      { decision: 'approve' },
      owner,
    );
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ status: 'approved', decidedByName: 'Khady Sow' });
    const after = await call('GET', `/catalog/products/${product.id}`, undefined, owner);
    expect(after.body).toMatchObject({ salePriceXof: 945 });

    const history = (
      await call('GET', `/pricing/products/${product.id}/prices`, undefined, cashier)
    ).body as unknown as {
      changes: { oldPriceXof: number; newPriceXof: number; validatedByName: string | null }[];
      pending: unknown;
    };
    expect(history.pending).toBeNull();
    expect(history.changes.map((c) => [c.oldPriceXof, c.newPriceXof, c.validatedByName])).toEqual([
      [630, 945, 'Khady Sow'],
      [600, 630, null],
    ]);
  });

  it('un refus de changement de prix exige une raison et laisse le prix', async () => {
    const big = await call(
      'POST',
      `/catalog/products/${product.id}`,
      { product: productInput(500, 'Paracétamol 500 mg boîte de 16'), reason: 'Promotion' },
      pharmacist,
    );
    const requestId = (big.body.pendingPriceChange as { requestId: string }).requestId;
    const decide = (body: Record<string, unknown>) =>
      call('POST', `/pricing/price-changes/${requestId}/decision`, body, owner);
    expect((await decide({ decision: 'reject' })).status).toBe(400);
    expect(
      (await decide({ decision: 'reject', comment: 'Pas de promotion ce mois' })).body,
    ).toMatchObject({ status: 'rejected' });
    const after = await call('GET', `/catalog/products/${product.id}`, undefined, owner);
    expect(after.body).toMatchObject({ salePriceXof: 945 });
  });

  it('le rapport de journée compte les remises ; elles sont figées', async () => {
    const r = (await call('GET', '/cash/day-report', undefined, owner)).body as unknown as {
      discounts: { count: number; totalXof: number };
    };
    expect(r.discounts).toEqual({ count: 3, totalXof: 300 + 900 + 600 });
    const db = app.get(DatabaseService);
    await expect(
      db.withTenant(a.tenantId, (c) => c.query('UPDATE sale_discounts SET amount_xof = 1')),
    ).rejects.toThrow();
  });
});
