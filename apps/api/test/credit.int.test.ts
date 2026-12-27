/**
 * Tests d'intégration du crédit client (S6b-1, ADR-0012) : API HTTP complète contre PostgreSQL.
 * Ignorés si DATABASE_URL n'est pas défini ; toujours exécutés en CI.
 */
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { dakarToday } from '@pharvo/domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { BootstrapService, type BootstrapResult } from '../src/identity/bootstrap.service';
import { currentTotp } from '../src/identity/secrets';
import { acceptGivenPasswords } from './helpers';

const hasDb = Boolean(process.env.DATABASE_URL);

type Body = Record<string, unknown> & { code?: string; message?: string };
interface Res {
  status: number;
  body: Body & Body[];
}

interface Customer {
  id: string;
  fullName: string;
  creditLimitXof: number;
  balanceXof: number;
  availableXof: number;
  oldestUnpaidAt: string | null;
  overdue: boolean;
}

describe.skipIf(!hasDb)('crédit client (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let a: BootstrapResult;
  let owner: string;
  let cashier: string;
  let pharmacist: string;
  let product: { id: string };
  let awa: Customer;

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

  async function employee(login: string, fullName: string, templateKey: string, pin: string) {
    const password = 'Equipe2026x';
    const created = await call('POST', '/users', { fullName, login, password, pin }, owner);
    expect(created.status).toBe(201);
    const roles = (await call('GET', '/roles', undefined, owner)).body as unknown as {
      id: string;
      templateKey: string | null;
    }[];
    const role = roles.find((r) => r.templateKey === templateKey)!;
    expect(
      (await call('POST', `/roles/${role.id}/assign`, { userId: created.body.id }, owner)).status,
    ).toBe(201);
    const r = await call('POST', '/auth/login', {
      deviceId: a.device.id,
      deviceSecret: a.device.secret,
      login,
      password,
    });
    return r.body.token as string;
  }

  /** Vente de `qty` boîtes à 600 F, réglée par les paiements donnés. */
  const sell = (
    token: string,
    qty: number,
    payments: Record<string, unknown>[],
    extra: Record<string, unknown> = {},
  ) =>
    call(
      'POST',
      '/sales',
      {
        clientSaleId: randomUUID(),
        lines: [{ productId: product.id, quantity: qty, unitPriceXof: 600 }],
        payments,
        ...extra,
      },
      token,
    );

  const customer = async (id: string) =>
    (await call('GET', `/customers/${id}`, undefined, owner)).body as unknown as Customer & {
      entries: { kind: string; amountXof: number; saleNo: number | null; method: string | null }[];
    };

  beforeAll(async () => {
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    await app.init();
    acceptGivenPasswords(app);
    await app.getHttpAdapter().getInstance().ready();
    a = await app.get(BootstrapService).bootstrap({
      pharmacyName: 'Pharmacie de la Corniche (test S6b)',
      ownerFullName: 'Ndèye Sarr',
      ownerLogin: 'ndeye.sarr',
    });
    const login = await call('POST', '/auth/login', {
      deviceId: a.device.id,
      deviceSecret: a.device.secret,
      login: a.owner.login,
      password: a.owner.temporaryPassword,
    });
    owner = login.body.token as string;
    const secret = (await call('POST', '/auth/mfa/setup', undefined, owner)).body.secret as string;
    offset += 30_000;
    await call('POST', '/auth/mfa/activate', { code: currentTotp(secret, Date.now()) }, owner);
    cashier = await employee('ibou.diallo', 'Ibou Diallo', 'cashier', '4826');
    pharmacist = await employee('fatou.kane', 'Fatou Kane', 'pharmacist', '7391');

    expect((await call('POST', '/cash/drawers', { name: 'Caisse 2' }, owner)).status).toBe(201);
    const drawers = (await call('GET', '/cash/drawers', undefined, owner)).body as unknown as {
      id: string;
      name: string;
    }[];
    for (const [token, name] of [
      [cashier, 'Caisse 1'],
      [pharmacist, 'Caisse 2'],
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

    const p = await call(
      'POST',
      '/catalog/products',
      { name: 'Sirop toux 125 ml', salePriceXof: 600, regulatory: { prescriptionRequired: false } },
      owner,
    );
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
            lotNumber: 'SIR-1',
            expiresOn: d.toISOString().slice(0, 10),
            openingQuantity: 100,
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

  it('règle le plafond proposé et le délai de retard (titulaire seul)', async () => {
    const s = await call('GET', '/customers/settings', undefined, cashier);
    expect(s.body).toEqual({ defaultLimitXof: 0, overdueDays: 30 });
    expect(
      (
        await call(
          'POST',
          '/customers/settings',
          { defaultLimitXof: 5000, overdueDays: 30 },
          cashier,
        )
      ).status,
    ).toBe(403);
    expect(
      (await call('POST', '/customers/settings', { defaultLimitXof: -1, overdueDays: 30 }, owner))
        .status,
    ).toBe(400);
    const ok = await call(
      'POST',
      '/customers/settings',
      { defaultLimitXof: 5000, overdueDays: 30 },
      owner,
    );
    expect(ok.status).toBe(201);
    expect(ok.body).toEqual({ defaultLimitXof: 5000, overdueDays: 30 });
  });

  it('crée une fiche client avec le plafond proposé', async () => {
    expect(
      (await call('POST', '/customers', { fullName: 'Awa Ndiaye', phone: '12' }, cashier)).status,
    ).toBe(400);
    const r = await call(
      'POST',
      '/customers',
      { fullName: 'Awa Ndiaye', phone: '77 123 45 67', address: 'Médina, rue 11' },
      cashier,
    );
    expect(r.status).toBe(201);
    awa = r.body as unknown as Customer;
    expect(awa).toMatchObject({
      fullName: 'Awa Ndiaye',
      creditLimitXof: 5000,
      balanceXof: 0,
      availableXof: 5000,
      overdue: false,
    });
    const byPhone = await call('GET', '/customers?q=771234', undefined, cashier);
    expect((byPhone.body as unknown as Customer[]).map((c) => c.id)).toEqual([awa.id]);
    const byName = await call('GET', '/customers?q=ndiaye', undefined, cashier);
    expect((byName.body as unknown as Customer[]).map((c) => c.id)).toEqual([awa.id]);
  });

  it('refuse une part à crédit sans client, ou pour un client inconnu', async () => {
    const noCustomer = await sell(cashier, 1, [{ method: 'credit', amountXof: 600 }]);
    expect(noCustomer.status).toBe(400);
    expect(noCustomer.body.message).toContain('Choisissez le client');
    const unknown = await sell(cashier, 1, [{ method: 'credit', amountXof: 600 }], {
      customerId: randomUUID(),
    });
    expect(unknown.status).toBe(404);
  });

  it('vend en partie à crédit dans la limite du plafond', async () => {
    const r = await sell(
      cashier,
      2,
      [
        { method: 'cash', amountXof: 200 },
        { method: 'credit', amountXof: 1000 },
      ],
      { customerId: awa.id },
    );
    expect(r.status).toBe(201);
    expect(r.body.customerName).toBe('Awa Ndiaye');
    expect(r.body.payments).toEqual([
      { method: 'cash', amountXof: 200, reference: null },
      { method: 'credit', amountXof: 1000, reference: null },
    ]);
    expect(await customer(awa.id)).toMatchObject({ balanceXof: 1000, availableXof: 4000 });
    expect(
      (await sell(cashier, 6, [{ method: 'credit', amountXof: 3600 }], { customerId: awa.id }))
        .status,
    ).toBe(201);
    expect(await customer(awa.id)).toMatchObject({ balanceXof: 4600, availableXof: 400 });
  });

  it('au-delà du plafond, exige la validation d’un pharmacien', async () => {
    const over = [{ method: 'credit', amountXof: 1200 }];
    const refused = await sell(cashier, 2, over, { customerId: awa.id });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('credit_approval_required');
    expect(refused.body.message).toContain('400 F disponibles');

    const badPin = await sell(cashier, 2, over, {
      customerId: awa.id,
      creditApprover: { login: 'fatou.kane', secret: '0000' },
    });
    expect(badPin.status).toBe(403);
    expect(badPin.body.code).toBe('forbidden');

    const approved = await sell(cashier, 2, over, {
      customerId: awa.id,
      creditApprover: { login: 'fatou.kane', secret: '7391' },
    });
    expect(approved.status).toBe(201);
    expect(approved.body.creditApprovedByName).toBe('Fatou Kane');

    // Le pharmacien habilité vend lui-même au-delà du plafond.
    expect(
      (await sell(pharmacist, 1, [{ method: 'credit', amountXof: 600 }], { customerId: awa.id }))
        .status,
    ).toBe(201);
    expect(await customer(awa.id)).toMatchObject({ balanceXof: 6400, availableXof: 0 });
  });

  it('modifie le plafond avec un motif (titulaire ou délégué)', async () => {
    const body = { creditLimitXof: 10_000, reason: 'Cliente fidèle depuis 2019' };
    expect((await call('POST', `/customers/${awa.id}/credit-limit`, body, cashier)).status).toBe(
      403,
    );
    expect(
      (await call('POST', `/customers/${awa.id}/credit-limit`, { creditLimitXof: 10_000 }, owner))
        .status,
    ).toBe(400);
    const r = await call('POST', `/customers/${awa.id}/credit-limit`, body, owner);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ creditLimitXof: 10_000, balanceXof: 6400, availableXof: 3600 });
  });

  it('encaisse un remboursement à une caisse ouverte, sans doublon', async () => {
    const id = randomUUID();
    const tooMuch = await call(
      'POST',
      `/customers/${awa.id}/repayments`,
      { clientRepaymentId: randomUUID(), method: 'cash', amountXof: 7000 },
      cashier,
    );
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.message).toContain('6400 F');
    expect(
      (
        await call(
          'POST',
          `/customers/${awa.id}/repayments`,
          { clientRepaymentId: randomUUID(), method: 'wave', amountXof: 1000 },
          cashier,
        )
      ).status,
    ).toBe(400);
    // Le titulaire n'a pas de caisse ouverte : pas d'encaissement.
    const noSession = await call(
      'POST',
      `/customers/${awa.id}/repayments`,
      { clientRepaymentId: randomUUID(), method: 'cash', amountXof: 1000 },
      owner,
    );
    expect(noSession.status).toBe(409);
    expect(noSession.body.code).toBe('cash_session_required');

    const body = { clientRepaymentId: id, method: 'cash', amountXof: 2000 };
    const r = await call('POST', `/customers/${awa.id}/repayments`, body, cashier);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ balanceXof: 4400 });
    const again = await call('POST', `/customers/${awa.id}/repayments`, body, cashier);
    expect(again.status).toBe(201);
    expect(again.body).toMatchObject({ balanceXof: 4400 });

    // Espèces attendues du caissier : fonds 10 000 + 200 (vente) + 2 000 (remboursement).
    const session = (await call('GET', '/cash/sessions/current', undefined, cashier))
      .body as unknown as {
      totals: {
        byMethod: Record<string, number>;
        repayments: { count: number; totalXof: number };
        expectedCashXof: number;
      };
    };
    expect(session.totals.expectedCashXof).toBe(12_200);
    expect(session.totals.byMethod.credit).toBe(5800);
    expect(session.totals.repayments).toMatchObject({ count: 1, totalXof: 2000 });
  });

  it('présente le relevé et la liste des clients qui doivent de l’argent', async () => {
    const detail = await customer(awa.id);
    expect(detail.entries.map((e) => [e.kind, e.amountXof])).toEqual(
      expect.arrayContaining([
        ['sale', 1000],
        ['sale', 3600],
        ['sale', 1200],
        ['sale', 600],
        ['repayment', 2000],
      ]),
    );
    expect(detail.entries).toHaveLength(5);
    expect(detail.entries.find((e) => e.kind === 'repayment')!.method).toBe('cash');
    expect(detail.entries.filter((e) => e.kind === 'sale').every((e) => e.saleNo! > 0)).toBe(true);
    expect(detail.oldestUnpaidAt).not.toBeNull();

    await call('POST', '/customers', { fullName: 'Modou Fall', phone: '70 000 00 00' }, cashier);
    const debtors = (await call('GET', '/customers?filter=debtors', undefined, owner))
      .body as unknown as Customer[];
    expect(debtors.map((c) => c.fullName)).toEqual(['Awa Ndiaye']);
    const overdue = (await call('GET', '/customers?filter=overdue', undefined, owner))
      .body as unknown as Customer[];
    expect(overdue).toEqual([]);
    const all = (await call('GET', '/customers', undefined, owner)).body as unknown as Customer[];
    expect(all.map((c) => c.fullName)).toEqual(['Awa Ndiaye', 'Modou Fall']);
  });
});
