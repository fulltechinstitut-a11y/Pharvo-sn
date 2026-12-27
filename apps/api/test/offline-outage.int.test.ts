/**
 * Coupure de 8 heures (S10, 3e lot ; ADR-0023 et ADR-0024) : deux postes de caisse vendent sans
 * Internet (300 ventes, ruptures croisées sur deux produits rares), puis vident leurs files en
 * même temps, avec des renvois répétés. Aucune vente perdue, aucun doublon, aucun stock négatif ;
 * chaque vente qui ne passe plus est gardée en conflit et comptée « hors-ligne non enregistré ».
 * Ignoré si DATABASE_URL n'est pas défini ; toujours exécuté en CI.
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
interface Device {
  id: string;
  secret: string;
}
type Method = 'cash' | 'wave' | 'card';
interface Product {
  id: string;
  price: number;
  stock: number;
}
interface QueuedSale {
  poste: 0 | 1;
  userId: string;
  clientCreatedAt: string;
  sale: {
    clientSaleId: string;
    lines: { productId: string; quantity: number; unitPriceXof: number }[];
    payments: { method: Method; amountXof: number; reference?: string }[];
  };
}

const SALES = 300;
const EIGHT_HOURS = 8 * 3_600_000;

/** Tirage reproductible : le même scénario à chaque exécution. */
function prng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
    return s / 2_147_483_648;
  };
}

describe.skipIf(!hasDb)('coupure de 8 heures sur deux postes (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;
  let a: BootstrapResult;
  let owner: string;
  const postes: Device[] = [];
  const cashiers: { token: string; id: string }[] = [];
  const plenty: Product[] = [];
  const scarce: Product[] = [];
  const queues: [QueuedSale[], QueuedSale[]] = [[], []];
  const results = new Map<string, { status: string; saleNo?: number; code?: string }>();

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

  const sync = (device: Device, q: QueuedSale) =>
    app
      .inject({
        method: 'POST',
        url: '/api/sync/sales',
        payload: { userId: q.userId, clientCreatedAt: q.clientCreatedAt, sale: q.sale },
        headers: { 'x-pharvo-device': device.id, 'x-pharvo-device-secret': device.secret },
      })
      .then((res) => ({ status: res.statusCode, body: res.json() as Body }));

  async function product(name: string, price: number, stock: number): Promise<Product> {
    const p = await call('POST', '/catalog/products', { name, salePriceXof: price }, owner);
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
        openingQuantity: stock,
      },
      owner,
    );
    expect(l.status).toBe(201);
    return { id: p.body.id as string, price, stock };
  }

  const usable = async (productId: string) =>
    Number(
      (
        await db.withTenant(a.tenantId, (c) =>
          c.query<{ q: string }>(
            'SELECT coalesce(sum(quantity), 0) AS q FROM lot_balances WHERE product_id = $1',
            [productId],
          ),
        )
      ).rows[0]!.q,
    );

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
      pharmacyName: 'Pharmacie de Sor (test S10 coupure)',
      ownerFullName: 'Aminata Fall',
      ownerLogin: 'aminata.fall',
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
    const cashierRole = roles.find((r) => r.templateKey === 'cashier')!.id;
    const drawers = (await call('GET', '/cash/drawers', undefined, owner)).body as unknown as {
      id: string;
    }[];
    const second = await call('POST', '/cash/drawers', { name: 'Caisse 2' }, owner);
    expect(second.status).toBe(201);
    const drawerIds = [drawers[0]!.id, second.body.id as string];

    for (const [i, [login, fullName]] of [
      ['moussa.ba', 'Moussa Ba'],
      ['awa.diop', 'Awa Diop'],
    ].entries()) {
      const dev = await call('POST', '/devices', { name: `Comptoir ${i + 1}`, kind: 'pos' }, owner);
      expect(dev.status).toBe(201);
      const device = {
        id: (dev.body.device as { id: string }).id,
        secret: dev.body.secret as string,
      };
      postes.push(device);
      const created = await call(
        'POST',
        '/users',
        { fullName, login, password: 'Equipe2026x', pin: '4826' },
        owner,
      );
      expect(created.status).toBe(201);
      await call('POST', `/roles/${cashierRole}/assign`, { userId: created.body.id }, owner);
      const token = (
        await call('POST', '/auth/login', {
          deviceId: device.id,
          deviceSecret: device.secret,
          login,
          password: 'Equipe2026x',
        })
      ).body.token as string;
      cashiers.push({ token, id: created.body.id as string });
      // Caisse ouverte en ligne, avant la coupure.
      const opened = await call(
        'POST',
        '/cash/sessions',
        { clientSessionId: randomUUID(), drawerId: drawerIds[i], floatXof: 10_000 },
        token,
      );
      expect(opened.status).toBe(201);
    }

    for (const [name, price] of [
      ['Paracétamol 500', 600],
      ['Vitamine C', 1_000],
      ['Sirop toux', 2_500],
      ['Doliprane 1 g', 900],
      ['Ibuprofène 400', 1_200],
    ] as const) {
      plenty.push(await product(name, price, 400));
    }
    scarce.push(await product('Zinc 15 mg', 1_500, 5));
    scarce.push(await product('Fer 80 mg', 3_000, 4));

    // Huit heures de ventes hors-ligne. Chaque poste ne voit que son propre stock local :
    // sur les produits rares, les deux postes vendent les mêmes boîtes.
    const rand = prng(20261212);
    const localStock = [0, 1].map(() => new Map(scarce.map((p) => [p.id, p.stock])));
    // L'horloge de la base ne recule pas : les 8 h sont rejouées après l'ouverture des caisses.
    const start = Date.now() + 60_000;
    for (let i = 0; i < SALES; i++) {
      const poste = (rand() < 0.5 ? 0 : 1) as 0 | 1;
      const lines: QueuedSale['sale']['lines'] = [];
      const picked = new Set<string>();
      const n = 1 + Math.floor(rand() * 3);
      for (let k = 0; k < n; k++) {
        const useScarce = rand() < 0.08;
        const p = useScarce
          ? scarce[Math.floor(rand() * scarce.length)]!
          : plenty[Math.floor(rand() * plenty.length)]!;
        if (picked.has(p.id)) continue;
        const quantity = 1 + Math.floor(rand() * 2);
        if (useScarce) {
          const left = localStock[poste]!.get(p.id)!;
          if (left < quantity) continue; // Le poste affiche la rupture : pas de vente.
          localStock[poste]!.set(p.id, left - quantity);
        }
        picked.add(p.id);
        lines.push({ productId: p.id, quantity, unitPriceXof: p.price });
      }
      if (!lines.length) lines.push({ productId: plenty[0]!.id, quantity: 1, unitPriceXof: 600 });
      const total = lines.reduce((s, l) => s + l.quantity * l.unitPriceXof, 0);
      const r = rand();
      const payments: QueuedSale['sale']['payments'] =
        r < 0.6
          ? [{ method: 'cash', amountXof: total }]
          : r < 0.8
            ? [{ method: 'wave', amountXof: total, reference: `WV-${i}` }]
            : r < 0.9
              ? [{ method: 'card', amountXof: total }]
              : [
                  { method: 'cash', amountXof: Math.floor(total / 2) },
                  {
                    method: 'wave',
                    amountXof: total - Math.floor(total / 2),
                    reference: `WV-${i}`,
                  },
                ];
      queues[poste].push({
        poste,
        userId: cashiers[poste]!.id,
        clientCreatedAt: new Date(start + Math.round((i * EIGHT_HOURS) / SALES)).toISOString(),
        sale: { clientSaleId: randomUUID(), lines, payments },
      });
    }
  }, 120_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
  });

  it('les deux postes vident leurs files en même temps, avec des renvois', async () => {
    const rand = prng(42);
    const drain = async (poste: 0 | 1) => {
      for (const q of queues[poste]) {
        const r = await sync(postes[poste]!, q);
        expect(r.status).toBe(201);
        results.set(q.sale.clientSaleId, r.body as never);
        // Réponse perdue (coupure pendant l'envoi) : le poste renvoie la même vente.
        if (rand() < 0.1) expect((await sync(postes[poste]!, q)).body).toEqual(r.body);
      }
    };
    const t0 = realNow();
    await Promise.all([drain(0), drain(1)]);
    const seconds = (realNow() - t0) / 1000;
    console.info(`Synchronisation de ${SALES} ventes sur 2 postes : ${seconds.toFixed(1)} s`);

    expect(results.size).toBe(SALES);
    const statuses = [...results.values()].map((r) => r.status);
    expect(statuses.every((s) => s === 'confirmed' || s === 'conflict')).toBe(true);
    // Les deux postes ont vendu plus de boîtes rares qu'il n'y en avait : des conflits.
    expect(statuses.filter((s) => s === 'conflict').length).toBeGreaterThan(0);
  }, 300_000);

  it('aucune vente perdue ni en double, numéros de ticket continus', async () => {
    const confirmed = [...results.entries()].filter(([, r]) => r.status === 'confirmed');
    const ids = [...results.keys()];
    const rows = await db.withTenant(a.tenantId, (c) =>
      c.query<{ id: string; sale_no: string; offline_at: Date }>(
        'SELECT id, sale_no, offline_at FROM sales WHERE id = ANY($1::uuid[])',
        [ids],
      ),
    );
    expect(rows.rows).toHaveLength(confirmed.length);
    const nos = rows.rows.map((r) => Number(r.sale_no)).sort((x, y) => x - y);
    expect(new Set(nos).size).toBe(nos.length);
    expect(nos[nos.length - 1]! - nos[0]! + 1).toBe(nos.length);
    const byId = new Map([...queues[0], ...queues[1]].map((q) => [q.sale.clientSaleId, q]));
    for (const r of rows.rows) {
      expect(r.offline_at.toISOString()).toBe(byId.get(r.id)!.clientCreatedAt);
      expect(Number(r.sale_no)).toBe(results.get(r.id)!.saleNo);
    }
    const issues = await db.withTenant(a.tenantId, (c) =>
      c.query<{ id: string; status: string }>(
        'SELECT id, status FROM offline_sale_issues WHERE id = ANY($1::uuid[])',
        [ids],
      ),
    );
    expect(issues.rows).toHaveLength(SALES - confirmed.length);
    expect(issues.rows.every((r) => r.status === 'conflict')).toBe(true);
    // Seules des ventes avec un produit rare sont en conflit.
    const rare = new Set(scarce.map((p) => p.id));
    for (const r of issues.rows) {
      expect(byId.get(r.id)!.sale.lines.some((l) => rare.has(l.productId))).toBe(true);
    }
  });

  it('le stock ne devient jamais négatif et suit les ventes enregistrées', async () => {
    const sold = new Map<string, number>();
    for (const q of [...queues[0], ...queues[1]]) {
      if (results.get(q.sale.clientSaleId)!.status !== 'confirmed') continue;
      for (const l of q.sale.lines)
        sold.set(l.productId, (sold.get(l.productId) ?? 0) + l.quantity);
    }
    for (const p of [...plenty, ...scarce]) {
      const left = await usable(p.id);
      expect(left).toBe(p.stock - (sold.get(p.id) ?? 0));
      expect(left).toBeGreaterThanOrEqual(0);
    }
  });

  it('chaque caisse compte ses ventes enregistrées et met à part l’encaissé non enregistré', async () => {
    for (const poste of [0, 1] as const) {
      let cash = 0;
      let unrecorded = 0;
      let unrecordedCash = 0;
      for (const q of queues[poste]) {
        const c = q.sale.payments
          .filter((p) => p.method === 'cash')
          .reduce((s, p) => s + p.amountXof, 0);
        if (results.get(q.sale.clientSaleId)!.status === 'confirmed') cash += c;
        else {
          unrecorded++;
          unrecordedCash += c;
        }
      }
      const s = (await call('GET', '/cash/sessions/current', undefined, cashiers[poste]!.token))
        .body;
      const totals = s.totals as {
        byMethod: { cash: number };
        expectedCashXof: number;
        offlineUnrecorded: { count: number; cashXof: number };
      };
      expect(totals.byMethod.cash).toBe(cash);
      expect(totals.expectedCashXof).toBe(10_000 + cash);
      expect(totals.offlineUnrecorded).toMatchObject({
        count: unrecorded,
        cashXof: unrecordedCash,
      });
    }
    const conflicts = [...results.values()].filter((r) => r.status === 'conflict').length;
    const day = (await call('GET', '/cash/day-report', undefined, owner)).body.offlineSales as {
      pendingCount: number;
      unrecordedCount: number;
    };
    expect(day).toMatchObject({ pendingCount: conflicts, unrecordedCount: conflicts });
  });

  it('un renvoi complet des deux files ne change rien', async () => {
    const before = await db.withTenant(a.tenantId, (c) =>
      c.query<{ n: string }>('SELECT count(*) AS n FROM sales'),
    );
    for (const poste of [0, 1] as const) {
      for (const q of queues[poste]) {
        expect((await sync(postes[poste]!, q)).body).toEqual(results.get(q.sale.clientSaleId));
      }
    }
    const after = await db.withTenant(a.tenantId, (c) =>
      c.query<{ n: string }>('SELECT count(*) AS n FROM sales'),
    );
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n);
  }, 300_000);

  it('vente en ligne enregistrée mais réponse perdue : la file la confirme sans doublon', async () => {
    const clientSaleId = randomUUID();
    const p = plenty[1]!;
    const online = await call(
      'POST',
      '/sales',
      {
        clientSaleId,
        lines: [{ productId: p.id, quantity: 1, unitPriceXof: p.price }],
        payments: [{ method: 'cash', amountXof: p.price }],
      },
      cashiers[0]!.token,
    );
    expect(online.status).toBe(201);
    // Le poste n'a pas reçu la réponse : la même vente part par la file hors-ligne.
    const r = await sync(postes[0]!, {
      poste: 0,
      userId: cashiers[0]!.id,
      clientCreatedAt: new Date().toISOString(),
      sale: {
        clientSaleId,
        lines: [{ productId: p.id, quantity: 1, unitPriceXof: p.price }],
        payments: [{ method: 'cash', amountXof: p.price }],
      },
    });
    expect(r.body).toEqual({
      status: 'confirmed',
      saleId: clientSaleId,
      saleNo: online.body.saleNo,
    });
  });
});
