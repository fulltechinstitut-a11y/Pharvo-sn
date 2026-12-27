/**
 * Tests d'intégration des annulations et retours (S9, ADR-0018) : API HTTP complète contre
 * PostgreSQL. Ignorés si DATABASE_URL n'est pas défini ; toujours exécutés en CI.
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

interface RequestView {
  id: string;
  status: 'pending' | 'approved' | 'rejected';
  amountXof: number;
  refunds: Record<string, number>;
  reversalId: string | null;
  requestedByName: string;
  decidedByName: string | null;
}

describe.skipIf(!hasDb)('annulations et retours (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let a: BootstrapResult;
  let owner: string;
  let cashier: string;
  let validator: string;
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

  /** Vente de `qty` boîtes à 600 F. */
  const sell = async (token: string, qty: number, payments: Record<string, unknown>[]) => {
    const r = await call(
      'POST',
      '/sales',
      {
        clientSaleId: randomUUID(),
        lines: [{ productId: product.id, quantity: qty, unitPriceXof: 600 }],
        payments,
      },
      token,
    );
    expect(r.status).toBe(201);
    return r.body as unknown as { id: string; saleNo: number };
  };

  const ask = (token: string, saleId: string, body: Record<string, unknown>) =>
    call(
      'POST',
      `/reversals/sales/${saleId}`,
      { clientRequestId: randomUUID(), reason: 'Erreur de saisie', ...body },
      token,
    );

  const stock = async () =>
    (
      (await call('GET', `/catalog/products/${product.id}`, undefined, owner)).body as unknown as {
        lots: { quantity: number }[];
      }
    ).lots[0]!.quantity;

  const expectedCash = async (token: string) =>
    (
      (await call('GET', '/cash/sessions/current', undefined, token)).body as unknown as {
        totals: { expectedCashXof: number };
      }
    ).totals.expectedCashXof;

  beforeAll(async () => {
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    await app.init();
    acceptGivenPasswords(app);
    await app.getHttpAdapter().getInstance().ready();
    a = await app.get(BootstrapService).bootstrap({
      pharmacyName: 'Pharmacie du Plateau (test S9)',
      ownerFullName: 'Aminata Ba',
      ownerLogin: 'aminata.ba',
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
    const cashierRole = roles.find((r) => r.templateKey === 'cashier')!;
    const validatorRole = await call(
      'POST',
      '/roles',
      {
        name: 'Pharmacien validateur',
        permissions: [
          { module: 'sales', action: 'create' },
          { module: 'sales', action: 'view' },
          { module: 'cash_session', action: 'create', scope: 'own' },
          { module: 'cancellation', action: 'cancel' },
          { module: 'cancellation', action: 'validate', limits: { maxAmountXof: 50_000 } },
        ],
      },
      owner,
    );
    expect(validatorRole.status).toBe(201);
    cashier = await employee('ibou.diallo', 'Ibou Diallo', cashierRole.id);
    validator = await employee('fatou.kane', 'Fatou Kane', validatorRole.body.id as string);

    expect((await call('POST', '/cash/drawers', { name: 'Caisse 2' }, owner)).status).toBe(201);
    const drawers = (await call('GET', '/cash/drawers', undefined, owner)).body as unknown as {
      id: string;
      name: string;
    }[];
    for (const [token, name] of [
      [cashier, 'Caisse 1'],
      [validator, 'Caisse 2'],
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
      {
        name: 'Paracétamol 500 mg',
        salePriceXof: 600,
        regulatory: { prescriptionRequired: false },
      },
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
            lotNumber: 'PARA-1',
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

  it('règle délai, seuil et motifs (titulaire seul) ; valeurs par défaut sinon', async () => {
    const s = await call('GET', '/reversals/settings', undefined, cashier);
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ windowDays: 7, secondApprovalAboveXof: 10_000 });
    const settings = { ...(s.body as object), secondApprovalAboveXof: 2_000 };
    expect((await call('POST', '/reversals/settings', settings, cashier)).status).toBe(403);
    expect((await call('POST', '/reversals/settings', settings, owner)).status).toBe(201);
  });

  it('sous le seuil : le caissier annule seul ; stock et espèces reviennent', async () => {
    const before = await stock();
    const sale = await sell(cashier, 2, [{ method: 'cash', amountXof: 1_200 }]);
    expect(await expectedCash(cashier)).toBe(11_200);
    const r = await ask(cashier, sale.id, { kind: 'cancel' });
    expect(r.status).toBe(201);
    const view = r.body as unknown as RequestView;
    expect(view).toMatchObject({ status: 'approved', amountXof: 1_200, refunds: { cash: 1_200 } });
    expect(view.reversalId).not.toBeNull();
    expect(await stock()).toBe(before);
    expect(await expectedCash(cashier)).toBe(10_000);
    // Déjà annulé : rien à rendre.
    expect((await ask(cashier, sale.id, { kind: 'cancel' })).status).toBe(400);
  });

  it('motif inconnu ou « Autre » sans commentaire : refusé', async () => {
    const sale = await sell(cashier, 1, [{ method: 'cash', amountXof: 600 }]);
    expect((await ask(cashier, sale.id, { kind: 'cancel', reason: 'Je veux' })).status).toBe(400);
    expect((await ask(cashier, sale.id, { kind: 'cancel', reason: 'Autre' })).status).toBe(400);
  });

  it('au-delà du seuil : en attente, validée par une autre personne, jamais par soi-même', async () => {
    const sale = await sell(cashier, 5, [
      { method: 'wave', amountXof: 3_000, reference: 'WV-123' },
    ]);
    const r = await ask(cashier, sale.id, { kind: 'return', lines: [{ lineNo: 1, quantity: 4 }] });
    expect(r.status).toBe(201);
    const pending = r.body as unknown as RequestView;
    expect(pending).toMatchObject({ status: 'pending', amountXof: 2_400, reversalId: null });

    // En attente : rien n'est rendu et la quantité est réservée.
    expect(
      (await ask(cashier, sale.id, { kind: 'return', lines: [{ lineNo: 1, quantity: 2 }] })).status,
    ).toBe(400);
    const report = (await call('GET', '/cash/day-report', undefined, owner)).body as unknown as {
      reversals: { count: number; pendingCount: number };
    };
    expect(report.reversals.pendingCount).toBe(1);

    // Le caissier n'a pas le droit de valider.
    expect(
      (await call('POST', `/reversals/${pending.id}/decision`, { decision: 'approve' }, cashier))
        .status,
    ).toBe(403);
    // Le validateur ne peut pas valider sa propre demande.
    const own = await ask(validator, sale.id, {
      kind: 'return',
      lines: [{ lineNo: 1, quantity: 1 }],
    });
    expect(own.body).toMatchObject({ status: 'approved' }); // 600 F : sous le seuil
    const big = await sell(validator, 10, [{ method: 'cash', amountXof: 6_000 }]);
    const ownBig = (await ask(validator, big.id, { kind: 'cancel' }))
      .body as unknown as RequestView;
    expect(ownBig.status).toBe('pending');
    expect(
      (await call('POST', `/reversals/${ownBig.id}/decision`, { decision: 'approve' }, validator))
        .status,
    ).toBe(403);

    // File d'attente : le validateur voit les deux demandes en attente.
    const queue = (await call('GET', '/reversals?status=pending', undefined, validator))
      .body as unknown as RequestView[];
    expect(queue.map((q) => q.id).sort()).toEqual([pending.id, ownBig.id].sort());
    // Le caissier ne voit que les siennes.
    const mine = (await call('GET', '/reversals', undefined, cashier))
      .body as unknown as RequestView[];
    expect(mine.every((q) => q.requestedByName === 'Ibou Diallo')).toBe(true);

    const ok = await call(
      'POST',
      `/reversals/${pending.id}/decision`,
      { decision: 'approve' },
      validator,
    );
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({
      status: 'approved',
      decidedByName: 'Fatou Kane',
      refunds: { wave: 2_400 },
    });
    expect(
      (await call('POST', `/reversals/${pending.id}/decision`, { decision: 'approve' }, owner))
        .status,
    ).toBe(409);

    // Refus : motif obligatoire ; la quantité redevient disponible.
    expect(
      (await call('POST', `/reversals/${ownBig.id}/decision`, { decision: 'reject' }, owner))
        .status,
    ).toBe(400);
    const no = await call(
      'POST',
      `/reversals/${ownBig.id}/decision`,
      { decision: 'reject', comment: 'Ticket correct' },
      owner,
    );
    expect(no.body).toMatchObject({ status: 'rejected' });
    expect(
      (await ask(validator, big.id, { kind: 'return', lines: [{ lineNo: 1, quantity: 1 }] }))
        .status,
    ).toBe(201);
  });

  it('le rapport de journée compte les annulations appliquées et les ventes nettes', async () => {
    const r = (await call('GET', '/cash/day-report', undefined, owner)).body as unknown as {
      sales: { totalXof: number };
      reversals: { count: number; totalXof: number; byMethod: Record<string, number> };
      netSalesXof: number;
    };
    expect(r.reversals.count).toBe(4);
    expect(r.reversals.byMethod.wave).toBe(3_000);
    expect(r.netSalesXof).toBe(r.sales.totalXof - r.reversals.totalXof);
  });

  it('interdit toute modification des demandes et contre-opérations', async () => {
    const db = app.get(DatabaseService);
    await expect(
      db.withTenant(a.tenantId, (c) => c.query('UPDATE sale_reversals SET total_xof = 1')),
    ).rejects.toThrow();
  });

  it('au-delà du délai, le ticket ne peut plus être annulé', async () => {
    const sale = await sell(cashier, 1, [{ method: 'cash', amountXof: 600 }]);
    offset += 8 * 24 * 60 * 60 * 1000;
    cashier = await login('ibou.diallo');
    // La base date la dernière activité avec sa propre horloge : on la cale sur l'horloge avancée.
    await app
      .get(DatabaseService)
      .withTenant(a.tenantId, (c) =>
        c.query('UPDATE auth_sessions SET last_seen_at = $1', [new Date(Date.now())]),
      );
    const r = await ask(cashier, sale.id, { kind: 'cancel' });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/plus de 7 jour/);
  });
});
