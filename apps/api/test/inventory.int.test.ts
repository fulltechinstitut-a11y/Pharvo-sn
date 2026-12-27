/**
 * Tests d'intégration de l'inventaire avec gel de zone (S12, ADR-0028) : API HTTP complète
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
import { currentTotp } from '../src/identity/secrets';
import { JournalService } from '../src/journal/journal.service';
import { acceptGivenPasswords } from './helpers';

const hasDb = Boolean(process.env.DATABASE_URL);

type Body = Record<string, unknown> & { code?: string; message?: string };
interface Res {
  status: number;
  body: Body & Body[];
}

describe.skipIf(!hasDb)('inventaire avec gel de zone (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let a: BootstrapResult;
  let owner: string;
  let receiver: string;
  let ibou: string;
  const products: Record<'A' | 'B' | 'C', string> = { A: '', B: '', C: '' };
  const lots: Record<'A' | 'B' | 'C', string> = { A: '', B: '', C: '' };
  let rayonA = '';
  let sansEmplacement = '';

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

  const total = async (k: 'A' | 'B' | 'C') =>
    (
      (await call('GET', `/catalog/products/${products[k]}`, undefined, owner)).body as unknown as {
        stock: { total: number };
      }
    ).stock.total;

  const breakage = (k: 'A' | 'B' | 'C', token = owner) =>
    call(
      'POST',
      '/stock/movements',
      { type: 'breakage', reason: 'Flacon cassé', lines: [{ lotId: lots[k], quantity: -1 }] },
      token,
    );

  beforeAll(async () => {
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    await app.init();
    acceptGivenPasswords(app);
    await app.getHttpAdapter().getInstance().ready();
    a = await app.get(BootstrapService).bootstrap({
      pharmacyName: 'Pharmacie de Ouakam (test S12 inventaire)',
      ownerFullName: 'Ndeye Faye',
      ownerLogin: 'ndeye.faye',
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
    receiver = await employee(
      'malick.sarr',
      'Malick Sarr',
      roles.find((r) => r.templateKey === 'receiver')!.id,
    );
    const lead = await call(
      'POST',
      '/roles',
      {
        name: 'Responsable stock',
        permissions: [
          { module: 'stock', action: 'view' },
          { module: 'stock', action: 'create' },
          { module: 'stock', action: 'validate' },
        ],
      },
      owner,
    );
    expect(lead.status).toBe(201);
    ibou = await employee('ibou.ndiaye', 'Ibou Ndiaye', lead.body.id as string);

    const d = new Date(`${dakarToday()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 300);
    const expiresOn = d.toISOString().slice(0, 10);
    const setup: ['A' | 'B' | 'C', string, string | null, number][] = [
      ['A', 'Sirop A', 'Rayon A', 20],
      ['B', 'Crème B', 'Réserve', 10],
      ['C', 'Gélules C', null, 5],
    ];
    for (const [k, name, location, qty] of setup) {
      const p = await call(
        'POST',
        '/catalog/products',
        { name, salePriceXof: 1_000, location },
        owner,
      );
      expect(p.status).toBe(201);
      expect(p.body.location).toBe(location);
      products[k] = p.body.id as string;
      const l = await call(
        'POST',
        '/stock/lots',
        { productId: products[k], lotNumber: `L-${k}`, expiresOn, openingQuantity: qty },
        owner,
      );
      expect(l.status).toBe(201);
      lots[k] = l.body.lotId as string;
    }

    // Caisse ouverte par le titulaire, pour vendre pendant l'inventaire.
    const drawers = (await call('GET', '/cash/drawers', undefined, owner)).body as unknown as {
      id: string;
    }[];
    const opened = await call(
      'POST',
      '/cash/sessions',
      { clientSessionId: randomUUID(), drawerId: drawers[0]!.id, floatXof: 10_000 },
      owner,
    );
    expect(opened.status).toBe(201);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
  });

  it('liste les emplacements et ouvre une zone ; pas deux inventaires sur la même zone', async () => {
    const locs = (await call('GET', '/inventories/locations', undefined, receiver))
      .body as unknown as { location: string; products: number }[];
    expect(locs.map((l) => l.location)).toEqual(['Rayon A', 'Réserve', '']);

    expect(
      (await call('POST', '/inventories', { label: 'Rayon A', locations: ['Rayon A'] }, receiver))
        .status,
    ).toBe(403);
    const opened = await call(
      'POST',
      '/inventories',
      { label: 'Rayon A décembre', locations: ['Rayon A'] },
      owner,
    );
    expect(opened.status).toBe(201);
    expect(opened.body).toMatchObject({ status: 'open', zoneLabel: 'Rayon A', lots: 1 });
    rayonA = opened.body.id as string;
    const all = await call('POST', '/inventories', { label: 'Tout', locations: null }, owner);
    expect(all.status).toBe(409);
  });

  it('gèle la zone sauf les ventes', async () => {
    const frozen = await breakage('A');
    expect(frozen.status).toBe(409);
    expect(frozen.body.code).toBe('inventory_frozen');
    expect(frozen.body.message).toContain('Rayon A décembre');
    expect((await breakage('B')).status).toBe(201);

    const moved = await call(
      'POST',
      `/catalog/products/${products.A}`,
      {
        product: { name: 'Sirop A', salePriceXof: 1_000, location: 'Réserve' },
        reason: 'Rangement',
      },
      owner,
    );
    expect(moved.status).toBe(409);
    expect(moved.body.message).toContain('emplacement');

    const sold = await call(
      'POST',
      '/sales',
      {
        clientSaleId: randomUUID(),
        lines: [{ productId: products.A, quantity: 3, unitPriceXof: 1_000 }],
        payments: [{ method: 'cash', amountXof: 3_000 }],
      },
      owner,
    );
    expect(sold.status).toBe(201);
    expect(await total('A')).toBe(17);
  });

  it('comptage aveugle : la feuille ne montre pas le stock théorique', async () => {
    const sheet = await call('GET', `/inventories/${rayonA}/sheet`, undefined, receiver);
    expect(sheet.status).toBe(200);
    const lines = sheet.body.lines as unknown as Record<string, unknown>[];
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toHaveProperty('theoreticalQty');
    expect(lines[0]).not.toHaveProperty('currentQty');
    expect((await call('GET', `/inventories/${rayonA}/review`, undefined, receiver)).status).toBe(
      403,
    );

    const outside = await call(
      'POST',
      `/inventories/${rayonA}/counts`,
      { lotId: lots.B, quantity: 3 },
      receiver,
    );
    expect(outside.status).toBe(400);
    const first = await call(
      'POST',
      `/inventories/${rayonA}/counts`,
      { lotId: lots.A, quantity: 14 },
      receiver,
    );
    expect(first.status).toBe(201);
    // Recomptage : le dernier comptage fait foi.
    const again = await call(
      'POST',
      `/inventories/${rayonA}/counts`,
      { lotId: lots.A, quantity: 15 },
      receiver,
    );
    expect(again.status).toBe(201);
    expect(again.body).toMatchObject({ countedQty: 15, countedByName: 'Malick Sarr' });
  });

  it('valide par une autre personne : écarts motivés, stock régularisé, zone dégelée', async () => {
    const review = await call('GET', `/inventories/${rayonA}/review`, undefined, ibou);
    expect(review.status).toBe(200);
    expect(review.body).toMatchObject({ missing: 0, gapValueXof: 2_000 });
    expect((review.body.lines as unknown as Record<string, unknown>[])[0]).toMatchObject({
      theoreticalQty: 17,
      countedQty: 15,
      gap: -2,
      applied: -2,
    });

    const noReason = await call('POST', `/inventories/${rayonA}/validate`, {}, ibou);
    expect(noReason.status).toBe(400);
    expect(noReason.body.message).toContain('Motif manquant');

    const ok = await call(
      'POST',
      `/inventories/${rayonA}/validate`,
      { reasons: [{ lotId: lots.A, reason: 'Deux flacons introuvables' }], comment: 'RAS' },
      ibou,
    );
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({
      campaign: { status: 'validated', closedByName: 'Ibou Ndiaye' },
    });
    expect(await total('A')).toBe(15);
    expect((await breakage('A')).status).toBe(201);

    const ops = await app.get(JournalService).listByTypePrefixes(a.tenantId, ['inventory.'], 20);
    expect(ops.map((o) => o.type)).toEqual(
      expect.arrayContaining(['inventory.open', 'inventory.count', 'inventory.validate']),
    );
    expect((await app.get(JournalService).verify(a.tenantId)).ok).toBe(true);
  });

  it('refuse la validation à un compteur et tant qu’un lot en stock n’est pas compté', async () => {
    const opened = await call(
      'POST',
      '/inventories',
      { label: 'Produits sans emplacement', locations: [''] },
      owner,
    );
    expect(opened.status).toBe(201);
    sansEmplacement = opened.body.id as string;

    const missing = await call('POST', `/inventories/${sansEmplacement}/validate`, {}, owner);
    expect(missing.status).toBe(400);
    expect(missing.body.message).toContain('pas encore comptés');

    expect(
      (
        await call(
          'POST',
          `/inventories/${sansEmplacement}/counts`,
          { lotId: lots.C, quantity: 5 },
          ibou,
        )
      ).status,
    ).toBe(201);
    const self = await call('POST', `/inventories/${sansEmplacement}/validate`, {}, ibou);
    expect(self.status).toBe(403);

    expect(
      (await call('POST', `/inventories/${sansEmplacement}/cancel`, { reason: 'x' }, owner)).status,
    ).toBe(400);
    const cancelled = await call(
      'POST',
      `/inventories/${sansEmplacement}/cancel`,
      { reason: 'Comptage à refaire demain' },
      owner,
    );
    expect(cancelled.status).toBe(201);
    expect(cancelled.body).toMatchObject({
      status: 'cancelled',
      comment: 'Comptage à refaire demain',
    });
    expect((await breakage('C')).status).toBe(201);
    expect(
      (
        await call(
          'POST',
          `/inventories/${sansEmplacement}/counts`,
          { lotId: lots.C, quantity: 4 },
          ibou,
        )
      ).status,
    ).toBe(409);

    const list = (await call('GET', '/inventories', undefined, receiver)).body as unknown as {
      id: string;
      status: string;
    }[];
    expect(list.map((c) => c.status).sort()).toEqual(['cancelled', 'validated']);
  });
});
