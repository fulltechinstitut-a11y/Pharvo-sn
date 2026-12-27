/**
 * Tests d'intégration de la correction du moyen de paiement (S9, ADR-0021) : API HTTP complète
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

describe.skipIf(!hasDb)('correction du moyen de paiement (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let a: BootstrapResult;
  let owner: string;
  let cashier: string;
  let lead: string;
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
  const PIN = '4826';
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
      { fullName, login: l, password: PASSWORD, pin: PIN },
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

  /** Vente de `qty` boîtes à 1 000 F. */
  async function sell(token: string, qty: number, payments: Record<string, unknown>[]) {
    const r = await call(
      'POST',
      '/sales',
      {
        clientSaleId: randomUUID(),
        lines: [{ productId: product.id, quantity: qty, unitPriceXof: 1_000 }],
        payments,
      },
      token,
    );
    expect(r.status).toBe(201);
    return r.body as unknown as { id: string; saleNo: number };
  }

  const correct = (token: string, saleId: string, body: Record<string, unknown>) =>
    call(
      'POST',
      `/payment-corrections/sales/${saleId}`,
      {
        clientCorrectionId: randomUUID(),
        reason: 'Erreur de saisie du moyen',
        approver: null,
        ...body,
      },
      token,
    );

  const totals = async (token: string) =>
    (await call('GET', '/cash/sessions/current', undefined, token)).body.totals as {
      byMethod: Record<string, number>;
      expectedCashXof: number;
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
      pharmacyName: 'Pharmacie de Yoff (test S9 paiements)',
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
    lead = await employee(
      'awa.diop',
      'Awa Diop',
      await role('Cheffe de shift paiements', [
        { module: 'sales', action: 'create' },
        { module: 'cash_session', action: 'create', scope: 'own' },
        { module: 'payment_correction', action: 'create' },
        { module: 'payment_correction', action: 'validate', limits: { maxAmountXof: 20_000 } },
      ]),
    );
    helper = await employee(
      'ndeye.fall',
      'Ndeye Fall',
      await role('Aide sans correction', [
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
      [lead, 'Caisse 2'],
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

    const p = await call(
      'POST',
      '/catalog/products',
      { name: 'Vitamine C', salePriceXof: 1_000, regulatory: { prescriptionRequired: false } },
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
            lotNumber: 'VITC-1',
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

  it('espèces vers Wave : validé sur place par une autre personne habilitée', async () => {
    const sale = await sell(cashier, 3, [{ method: 'cash', amountXof: 3_000 }]);
    const info = await call('GET', `/payment-corrections/sales/${sale.id}`, undefined, cashier);
    expect(info.status).toBe(200);
    expect(info.body).toMatchObject({ blocked: null, payments: { cash: 3_000 } });

    const body = { fromMethod: 'cash', toMethod: 'wave', amountXof: 3_000, reference: 'WV-1' };
    const missing = await correct(cashier, sale.id, body);
    expect(missing.status).toBe(403);
    expect(missing.body.code).toBe('payment_correction_approval_required');
    for (const l of ['moussa.ba', 'ndeye.fall']) {
      expect(
        (await correct(cashier, sale.id, { ...body, approver: { login: l, secret: PIN } })).status,
      ).toBe(403);
    }
    const ok = await correct(cashier, sale.id, {
      ...body,
      approver: { login: 'awa.diop', secret: PIN },
    });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({
      saleNo: sale.saleNo,
      fromMethod: 'cash',
      toMethod: 'wave',
      approvedByName: 'Awa Diop',
    });

    const t = await totals(cashier);
    expect(t.byMethod).toMatchObject({ cash: 0, wave: 3_000 });
    expect(t.expectedCashXof).toBe(10_000);
    const view = await call('GET', `/sales/${sale.id}`, undefined, cashier);
    expect(view.body.payments).toEqual([{ method: 'wave', amountXof: 3_000, reference: 'WV-1' }]);
  });

  it('Wave vers espèces : la personne corrige seule, avec un motif', async () => {
    const sale = await sell(cashier, 2, [{ method: 'wave', amountXof: 2_000, reference: 'WV-2' }]);
    const r = await correct(cashier, sale.id, {
      fromMethod: 'wave',
      toMethod: 'cash',
      amountXof: 2_000,
      reason: 'Paiement électronique non abouti',
    });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ approvedByName: null });
    expect((await totals(cashier)).expectedCashXof).toBe(12_000);
  });

  it('refuse un montant trop grand, un motif inconnu et une référence manquante', async () => {
    const sale = await sell(cashier, 1, [{ method: 'card', amountXof: 1_000 }]);
    expect(
      (await correct(cashier, sale.id, { fromMethod: 'card', toMethod: 'cash', amountXof: 1_500 }))
        .status,
    ).toBe(400);
    expect(
      (
        await correct(cashier, sale.id, {
          fromMethod: 'card',
          toMethod: 'cash',
          amountXof: 1_000,
          reason: 'Fatigue',
        })
      ).status,
    ).toBe(400);
    expect(
      (await correct(cashier, sale.id, { fromMethod: 'card', toMethod: 'wave', amountXof: 1_000 }))
        .status,
    ).toBe(400);
    expect(
      (await correct(cashier, sale.id, { fromMethod: 'wave', toMethod: 'cash', amountXof: 500 }))
        .status,
    ).toBe(400);
  });

  it('un ticket d’une autre caisse, annulé, ou sans le droit : refusé', async () => {
    const other = await sell(lead, 1, [{ method: 'cash', amountXof: 1_000 }]);
    const info = await call('GET', `/payment-corrections/sales/${other.id}`, undefined, cashier);
    expect(info.body.blocked).toMatch(/votre caisse encore ouverte/);
    expect(
      (await correct(cashier, other.id, { fromMethod: 'cash', toMethod: 'card', amountXof: 1_000 }))
        .status,
    ).toBe(409);

    const cancelled = await sell(cashier, 1, [{ method: 'card', amountXof: 1_000 }]);
    const rev = await call(
      'POST',
      `/reversals/sales/${cancelled.id}`,
      { clientRequestId: randomUUID(), kind: 'cancel', reason: 'Erreur de saisie' },
      cashier,
    );
    expect(rev.status).toBe(201);
    expect(
      (
        await correct(cashier, cancelled.id, {
          fromMethod: 'card',
          toMethod: 'cash',
          amountXof: 1_000,
        })
      ).status,
    ).toBe(409);

    const mine = await sell(helper, 1, [{ method: 'card', amountXof: 1_000 }]);
    expect(
      (await correct(helper, mine.id, { fromMethod: 'card', toMethod: 'cash', amountXof: 1_000 }))
        .status,
    ).toBe(403);
  });

  it('un renvoi ne crée pas de doublon ; les corrections sont listées et figées', async () => {
    const sale = await sell(cashier, 1, [{ method: 'card', amountXof: 1_000 }]);
    const id = randomUUID();
    const body = {
      clientCorrectionId: id,
      fromMethod: 'card',
      toMethod: 'orange_money',
      amountXof: 1_000,
      reference: 'OM-7',
    };
    expect((await correct(cashier, sale.id, body)).status).toBe(201);
    expect((await correct(cashier, sale.id, body)).status).toBe(201);
    const list = (await call('GET', '/payment-corrections', undefined, owner)).body as unknown as {
      id: string;
    }[];
    expect(list.filter((c) => c.id === id)).toHaveLength(1);
    expect(list).toHaveLength(3);
    const db = app.get(DatabaseService);
    await expect(
      db.withTenant(a.tenantId, (c) =>
        c.query('UPDATE sale_payment_corrections SET amount_xof = 1'),
      ),
    ).rejects.toThrow();
  });
});
