/**
 * Tests d'intégration de la vente hors-ligne (S10, ADR-0023) : envoi de la file par le poste,
 * idempotence, conflits et rejets gardés. API HTTP complète contre PostgreSQL. Ignorés si
 * DATABASE_URL n'est pas défini ; toujours exécutés en CI.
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

describe.skipIf(!hasDb)('vente hors-ligne (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;
  let a: BootstrapResult;
  let owner: string;
  let ownerId: string;
  let cashier: string;
  let cashierId: string;
  let helperId: string;
  let vitc: string;
  let last: string;
  let amox: string;
  /** Poste de caisse : celui de l'amorçage est un poste de back-office. */
  let pos: { id: string; secret: string };
  let conflictId: string;
  let rxId: string;
  let noRightId: string;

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
        deviceId: pos.id,
        deviceSecret: pos.secret,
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

  const sync = (body: Record<string, unknown>, secret = pos.secret) =>
    app
      .inject({
        method: 'POST',
        url: '/api/sync/sales',
        payload: body,
        headers: { 'x-pharvo-device': pos.id, 'x-pharvo-device-secret': secret },
      })
      .then((res) => ({ status: res.statusCode, body: res.json() as Body }));

  const offlineSale = (userId: string, productId: string, qty: number, price: number) => ({
    userId,
    // Peu après l'ouverture de la caisse : la vente lui est rattachée (ADR-0024).
    clientCreatedAt: new Date(Date.now() - 60_000).toISOString(),
    sale: {
      clientSaleId: randomUUID(),
      lines: [{ productId, quantity: qty, unitPriceXof: price }],
      payments: [{ method: 'cash', amountXof: qty * price }],
    },
  });

  async function product(name: string, price: number, qty: number, rx = false) {
    const p = await call(
      'POST',
      '/catalog/products',
      { name, salePriceXof: price, regulatory: { prescriptionRequired: rx } },
      owner,
    );
    expect(p.status).toBe(201);
    const d = new Date(`${dakarToday()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 300);
    const l = await call(
      'POST',
      '/stock/lots',
      {
        productId: p.body.id,
        lotNumber: `${name.slice(0, 3).toUpperCase()}-1`,
        expiresOn: d.toISOString().slice(0, 10),
        openingQuantity: qty,
      },
      owner,
    );
    expect(l.status).toBe(201);
    return p.body.id as string;
  }

  beforeAll(async () => {
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    await app.init();
    acceptGivenPasswords(app);
    await app.getHttpAdapter().getInstance().ready();
    db = app.get(DatabaseService);
    a = await app.get(BootstrapService).bootstrap({
      pharmacyName: 'Pharmacie de Yoff (test S10 hors-ligne)',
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
    ownerId = (await call('GET', '/auth/me', undefined, owner)).body.id as string;
    const dev = await call('POST', '/devices', { name: 'Comptoir 1', kind: 'pos' }, owner);
    expect(dev.status).toBe(201);
    pos = { id: (dev.body.device as { id: string }).id, secret: dev.body.secret as string };

    const roles = (await call('GET', '/roles', undefined, owner)).body as unknown as {
      id: string;
      templateKey: string | null;
    }[];
    cashier = await employee(
      'moussa.ba',
      'Moussa Ba',
      roles.find((r) => r.templateKey === 'cashier')!.id,
    );
    cashierId = (await call('GET', '/auth/me', undefined, cashier)).body.id as string;
    const helperToken = await employee(
      'ndeye.fall',
      'Ndeye Fall',
      await role('Sans vente', [{ module: 'stock', action: 'view' }]),
    );
    helperId = (await call('GET', '/auth/me', undefined, helperToken)).body.id as string;

    const drawers = (await call('GET', '/cash/drawers', undefined, owner)).body as unknown as {
      id: string;
    }[];
    const opened = await call(
      'POST',
      '/cash/sessions',
      { clientSessionId: randomUUID(), drawerId: drawers[0]!.id, floatXof: 5_000 },
      cashier,
    );
    expect(opened.status).toBe(201);

    vitc = await product('Vitamine C', 1_000, 10);
    last = await product('Dernier sirop', 2_000, 1);
    amox = await product('Amoxicilline', 3_000, 5, true);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
  });

  it('enregistre une vente hors-ligne au nom du caissier, une seule fois', async () => {
    const body = offlineSale(cashierId, vitc, 2, 1_000);
    const first = await sync(body);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ status: 'confirmed', saleId: body.sale.clientSaleId });
    const again = await sync(body);
    expect(again.body).toEqual(first.body);

    const rows = await db.withTenant(a.tenantId, (c) =>
      c.query<{ created_by: string; offline_at: Date; local_ts: Date; n: string }>(
        `SELECT s.created_by, s.offline_at, o.local_ts,
                (SELECT count(*) FROM sales WHERE id = s.id) AS n
         FROM sales s JOIN operations o ON o.id = s.id WHERE s.id = $1`,
        [body.sale.clientSaleId],
      ),
    );
    expect(rows.rows[0]!.created_by).toBe(cashierId);
    expect(rows.rows[0]!.n).toBe('1');
    expect(rows.rows[0]!.offline_at.toISOString()).toBe(body.clientCreatedAt);
    expect(rows.rows[0]!.local_ts.toISOString()).toBe(body.clientCreatedAt);

    const totals = (await call('GET', '/cash/sessions/current', undefined, cashier)).body
      .totals as { expectedCashXof: number };
    expect(totals.expectedCashXof).toBe(7_000);
  });

  it('le prix encaissé au comptoir fait foi, même s’il a changé depuis', async () => {
    const change = await call(
      'POST',
      `/catalog/products/${vitc}`,
      {
        product: { name: 'Vitamine C', familyId: null, salePriceXof: 1_100, barcodes: [] },
        reason: 'Hausse fournisseur',
      },
      owner,
    );
    expect(change.status).toBe(200);
    expect(change.body.salePriceXof).toBe(1_100);
    const r = await sync(offlineSale(cashierId, vitc, 1, 1_000));
    expect(r.body.status).toBe('confirmed');
  });

  it('dernier article vendu ailleurs : conflit gardé, jamais résolu en silence', async () => {
    const online = await call(
      'POST',
      '/sales',
      {
        clientSaleId: randomUUID(),
        lines: [{ productId: last, quantity: 1, unitPriceXof: 2_000 }],
        payments: [{ method: 'cash', amountXof: 2_000 }],
      },
      cashier,
    );
    expect(online.status).toBe(201);
    const body = offlineSale(cashierId, last, 1, 2_000);
    conflictId = body.sale.clientSaleId;
    const r = await sync(body);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'conflict', code: 'stock_conflict' });
    expect((await sync(body)).body).toEqual(r.body);
    const kept = await db.withTenant(a.tenantId, (c) =>
      c.query('SELECT status, user_id FROM offline_sale_issues WHERE id = $1', [
        body.sale.clientSaleId,
      ]),
    );
    expect(kept.rows).toEqual([{ status: 'conflict', user_id: cashierId }]);
    await expect(
      db.withTenant(a.tenantId, (c) =>
        c.query(`UPDATE offline_sale_issues SET status = 'rejected'`),
      ),
    ).rejects.toThrow();
  });

  it('rejette, en le gardant, ce qui ne peut pas être enregistré', async () => {
    const rx = await sync(offlineSale(cashierId, amox, 1, 3_000));
    expect(rx.body).toMatchObject({ status: 'rejected', code: 'approval_required' });
    const noRight = await sync(offlineSale(helperId, vitc, 1, 1_100));
    expect(noRight.body).toMatchObject({ status: 'rejected', code: 'forbidden' });
    rxId = rx.body.saleId as string;
    noRightId = noRight.body.saleId as string;
    const noSession = await sync(offlineSale(ownerId, vitc, 1, 1_100));
    expect(noSession.body).toMatchObject({ status: 'rejected', code: 'cash_session_required' });
  });

  it('refuse un poste inconnu et une vente hors-ligne à crédit', async () => {
    expect((await sync(offlineSale(cashierId, vitc, 1, 1_100), 'mauvais')).status).toBe(401);
    const credit = offlineSale(cashierId, vitc, 1, 1_100);
    credit.sale = { ...credit.sale, customerId: randomUUID() } as never;
    expect((await sync(credit)).status).toBe(400);
  });

  describe('résolution au back-office (ADR-0024)', () => {
    let decider: string;
    let cashierSession: string;
    const offlineTotals = async () =>
      (await call('GET', '/cash/sessions/current', undefined, cashier)).body.totals as {
        expectedCashXof: number;
        offlineUnrecorded: { count: number; totalXof: number; cashXof: number };
      };

    beforeAll(async () => {
      decider = await employee(
        'awa.diop',
        'Awa Diop',
        await role('Résolution hors-ligne', [{ module: 'offline_sales', action: 'validate' }]),
      );
      cashierSession = (await call('GET', '/cash/sessions/current', undefined, cashier)).body
        .id as string;
    });

    it('liste les ventes à résoudre, avec le manque et la caisse d’origine', async () => {
      expect((await call('GET', '/offline-sales', undefined, cashier)).status).toBe(403);
      const r = await call('GET', '/offline-sales?status=pending', undefined, decider);
      expect(r.status).toBe(200);
      const issues = r.body.issues as unknown as {
        id: string;
        lines: { shortage: number }[];
        origin: { cashSessionId: string; open: boolean } | null;
      }[];
      const conflict = issues.find((x) => x.id === conflictId)!;
      expect(conflict.lines[0]!.shortage).toBe(1);
      expect(conflict.origin).toMatchObject({ cashSessionId: cashierSession, open: true });
      expect(issues.find((x) => x.id === noRightId)!.origin).toBeNull();
      // Encaissé dans la caisse du caissier mais non enregistré : conflit + ordonnance.
      expect((await offlineTotals()).offlineUnrecorded).toEqual({
        count: 2,
        totalXof: 5_000,
        cashXof: 5_000,
      });
    });

    it('conflit : régularise le manque et enregistre au nom du caissier, une seule fois', async () => {
      expect((await call('POST', `/offline-sales/${conflictId}/record`, {}, cashier)).status).toBe(
        403,
      );
      const before = await offlineTotals();
      const r = await call('POST', `/offline-sales/${conflictId}/record`, {}, decider);
      expect(r.status).toBe(200);
      expect(r.body.decision).toMatchObject({ decision: 'recorded', adjusted: true });
      const saleNo = (r.body.decision as { saleNo: number }).saleNo;
      expect(saleNo).toBeGreaterThan(0);

      const after = await offlineTotals();
      expect(after.expectedCashXof).toBe(before.expectedCashXof + 2_000);
      expect(after.offlineUnrecorded.count).toBe(1);

      const sale = await db.withTenant(a.tenantId, (c) =>
        c.query<{ created_by: string; offline_at: Date }>(
          'SELECT created_by, offline_at FROM sales WHERE id = $1',
          [conflictId],
        ),
      );
      expect(sale.rows[0]!.created_by).toBe(cashierId);
      const adj = await db.withTenant(a.tenantId, (c) =>
        c.query<{ n: string }>(
          `SELECT count(*) AS n FROM stock_movements WHERE product_id = $1 AND type = 'adjustment'`,
          [last],
        ),
      );
      expect(adj.rows[0]!.n).toBe('1');

      // Le poste apprend la décision par le même envoi.
      const again = await sync({
        userId: cashierId,
        clientCreatedAt: new Date().toISOString(),
        sale: {
          clientSaleId: conflictId,
          lines: [{ productId: last, quantity: 1, unitPriceXof: 2_000 }],
          payments: [{ method: 'cash', amountXof: 2_000 }],
        },
      });
      expect(again.body).toEqual({ status: 'confirmed', saleId: conflictId, saleNo });
      expect((await call('POST', `/offline-sales/${conflictId}/record`, {}, decider)).status).toBe(
        409,
      );
    });

    it('ordonnance : seul qui peut la valider l’enregistre ; sinon rejet motivé', async () => {
      const denied = await call('POST', `/offline-sales/${rxId}/record`, {}, decider);
      expect(denied.status).toBe(403);
      expect(
        (await call('POST', `/offline-sales/${rxId}/reject`, { reason: '' }, decider)).status,
      ).toBe(400);
      const r = await call(
        'POST',
        `/offline-sales/${rxId}/reject`,
        { reason: 'Client remboursé au comptoir' },
        decider,
      );
      expect(r.status).toBe(200);
      expect(r.body.decision).toMatchObject({ decision: 'rejected', saleNo: null });
      // L'argent reste à justifier dans la caisse d'origine.
      expect((await offlineTotals()).offlineUnrecorded).toEqual({
        count: 1,
        totalXof: 3_000,
        cashXof: 3_000,
      });
      const day = (await call('GET', '/cash/day-report', undefined, owner)).body.offlineSales;
      expect(day).toMatchObject({ unrecordedCount: 1, unrecordedCashXof: 3_000 });
    });

    it('sans caisse d’origine : enregistre dans une caisse ouverte choisie', async () => {
      const missing = await call('POST', `/offline-sales/${noRightId}/record`, {}, decider);
      expect(missing.status).toBe(400);
      const r = await call(
        'POST',
        `/offline-sales/${noRightId}/record`,
        { cashSessionId: cashierSession, note: 'Argent remis dans la caisse 1' },
        decider,
      );
      expect(r.status).toBe(200);
      const sale = await db.withTenant(a.tenantId, (c) =>
        c.query<{ created_by: string; cash_session_id: string }>(
          'SELECT created_by, cash_session_id FROM sales WHERE id = $1',
          [noRightId],
        ),
      );
      expect(sale.rows[0]).toEqual({ created_by: helperId, cash_session_id: cashierSession });
      const pending = await call('GET', '/offline-sales?status=pending', undefined, decider);
      expect((pending.body.issues as unknown as { id: string }[]).map((x) => x.id)).not.toContain(
        noRightId,
      );
    });
  });
});
