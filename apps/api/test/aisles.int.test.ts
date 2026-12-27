/**
 * Tests d'intégration des rayons (ADR-0031) : API HTTP complète contre PostgreSQL.
 * Ignorés si DATABASE_URL n'est pas défini ; toujours exécutés en CI.
 * Invariant central : ranger un produit (rayon, étagère, niveau, emplacement) ne crée jamais
 * de mouvement de stock et ne change aucune quantité.
 */
import 'reflect-metadata';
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

describe.skipIf(!hasDb)('rayons et emplacements (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let a: BootstrapResult;
  let owner: string;
  let receiver: string;
  let para = '';
  let pediatrie = '';
  let sirop = '';
  let creme = '';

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

  const product = async (id: string) =>
    (await call('GET', `/catalog/products/${id}`, undefined, owner)).body as unknown as {
      location: string | null;
      aisleId: string | null;
      aisleName: string | null;
      aisleStatus: string | null;
      shelf: string | null;
      shelfLevel: string | null;
      slot: string | null;
      stock: { total: number; usable: number };
    };

  const stockOps = async (id: string) =>
    (
      (await call('GET', `/catalog/products/${id}/history`, undefined, owner)).body as unknown as {
        type: string;
        detail: { movements?: unknown };
      }[]
    ).filter((e) => e.detail.movements !== undefined).length;

  beforeAll(async () => {
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    await app.init();
    acceptGivenPasswords(app);
    await app.getHttpAdapter().getInstance().ready();
    a = await app.get(BootstrapService).bootstrap({
      pharmacyName: 'Pharmacie du Fleuve (test rayons)',
      ownerFullName: 'Awa Diop',
      ownerLogin: 'awa.diop.rayons',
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
    const created = await call(
      'POST',
      '/users',
      { fullName: 'Modou Fall', login: 'modou.fall', password: 'Equipe2026x', pin: '4826' },
      owner,
    );
    await call(
      'POST',
      `/roles/${roles.find((r) => r.templateKey === 'receiver')!.id}/assign`,
      { userId: created.body.id },
      owner,
    );
    receiver = (
      await call('POST', '/auth/login', {
        deviceId: a.device.id,
        deviceSecret: a.device.secret,
        login: 'modou.fall',
        password: 'Equipe2026x',
      })
    ).body.token as string;

    const d = new Date(`${dakarToday()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 400);
    const expiresOn = d.toISOString().slice(0, 10);
    for (const [name, qty, min] of [
      ['Sirop toux', 12, 2],
      ['Crème solaire', 0, 1],
    ] as const) {
      const p = await call(
        'POST',
        '/catalog/products',
        { name, salePriceXof: 2_500, minStock: min, location: 'Comptoir' },
        owner,
      );
      expect(p.status).toBe(201);
      if (name === 'Sirop toux') sirop = p.body.id as string;
      else creme = p.body.id as string;
      if (qty > 0) {
        const l = await call(
          'POST',
          '/stock/lots',
          { productId: p.body.id, lotNumber: 'L-1', expiresOn, openingQuantity: qty },
          owner,
        );
        expect(l.status).toBe(201);
      }
    }
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
  });

  it('crée des rayons (stock:configure) ; noms uniques ; consultation stock:view', async () => {
    const denied = await call('POST', '/catalog/aisles', { name: 'Hygiène' }, receiver);
    expect(denied.status).toBe(403);

    const p = await call(
      'POST',
      '/catalog/aisles',
      {
        name: '  Parapharmacie ',
        description: 'Soins, cosmétiques',
        placement: 'Salle de vente, mur gauche',
      },
      owner,
    );
    expect(p.status).toBe(201);
    expect(p.body).toMatchObject({
      name: 'Parapharmacie',
      placement: 'Salle de vente, mur gauche',
      status: 'active',
      productCount: 0,
    });
    para = p.body.id as string;
    const ped = await call('POST', '/catalog/aisles', { name: 'Pédiatrie' }, owner);
    expect(ped.status).toBe(201);
    pediatrie = ped.body.id as string;

    const dup = await call('POST', '/catalog/aisles', { name: 'PARAPHARMACIE' }, owner);
    expect(dup.status).toBe(409);

    const list = await call('GET', '/catalog/aisles', undefined, receiver);
    expect(list.status).toBe(200);
    expect((list.body as unknown as { name: string }[]).map((x) => x.name)).toEqual([
      'Parapharmacie',
      'Pédiatrie',
    ]);
  });

  it('range un produit dans un rayon sans aucun mouvement de stock', async () => {
    const before = await product(sirop);
    const opsBefore = await stockOps(sirop);
    const res = await call(
      'POST',
      `/catalog/products/${sirop}`,
      {
        product: {
          name: 'Sirop toux',
          salePriceXof: 2_500,
          minStock: 2,
          aisleId: para,
          shelf: 'E02',
          shelfLevel: 'N03',
          slot: 'P05',
        },
        reason: 'Rangement en parapharmacie',
      },
      owner,
    );
    expect(res.status).toBe(200);
    const after = await product(sirop);
    expect(after).toMatchObject({
      aisleId: para,
      aisleName: 'Parapharmacie',
      location: 'Parapharmacie',
      shelf: 'E02',
      shelfLevel: 'N03',
      slot: 'P05',
    });
    expect(after.stock).toEqual(before.stock);
    expect(await stockOps(sirop)).toBe(opsBefore);

    const orphan = await call(
      'POST',
      `/catalog/products/${creme}`,
      {
        product: { name: 'Crème solaire', salePriceXof: 2_500, minStock: 1, shelf: 'E01' },
        reason: 'Essai',
      },
      owner,
    );
    expect(orphan.status).toBe(400);
  });

  it('filtre le stock par rayon et présente le tableau de bord des rayons', async () => {
    const inPara = await call('GET', `/catalog/products?aisleId=${para}`, undefined, owner);
    expect((inPara.body as unknown as { id: string }[]).map((p) => p.id)).toEqual([sirop]);
    const none = await call('GET', '/catalog/products?aisleId=none', undefined, owner);
    expect((none.body as unknown as { id: string }[]).map((p) => p.id)).toEqual([creme]);
    expect((await call('GET', '/catalog/products?aisleId=abc', undefined, owner)).status).toBe(400);

    const overview = await call('GET', '/catalog/aisles/overview', undefined, receiver);
    expect(overview.status).toBe(200);
    expect(overview.body).toEqual([
      {
        aisleId: para,
        name: 'Parapharmacie',
        status: 'active',
        products: 1,
        outOfStock: 0,
        belowThreshold: 0,
        expiringSoon: 0,
        expired: 0,
      },
      {
        aisleId: pediatrie,
        name: 'Pédiatrie',
        status: 'active',
        products: 0,
        outOfStock: 0,
        belowThreshold: 0,
        expiringSoon: 0,
        expired: 0,
      },
      {
        aisleId: null,
        name: 'Sans rayon',
        status: null,
        products: 1,
        outOfStock: 1,
        belowThreshold: 0,
        expiringSoon: 0,
        expired: 0,
      },
    ]);
  });

  it('renomme un rayon : ses produits suivent, sauf pendant un inventaire de la zone', async () => {
    const renamed = await call(
      'POST',
      `/catalog/aisles/${para}`,
      { name: 'Parapharmacie & soins', description: null, placement: 'Mur gauche' },
      owner,
    );
    expect(renamed.status).toBe(200);
    expect((await product(sirop)).location).toBe('Parapharmacie & soins');

    const inv = await call(
      'POST',
      '/inventories',
      { label: 'Parapharmacie', locations: ['Parapharmacie & soins'] },
      owner,
    );
    expect(inv.status).toBe(201);
    const blocked = await call('POST', `/catalog/aisles/${para}`, { name: 'Parapharmacie' }, owner);
    expect(blocked.status).toBe(409);
    const moved = await call(
      'POST',
      `/catalog/products/${sirop}`,
      {
        product: { name: 'Sirop toux', salePriceXof: 2_500, minStock: 2, aisleId: pediatrie },
        reason: 'Changement de rayon',
      },
      owner,
    );
    expect(moved.status).toBe(409);
    expect(
      (
        await call(
          'POST',
          `/inventories/${inv.body.id as string}/cancel`,
          { reason: 'Test terminé' },
          owner,
        )
      ).status,
    ).toBe(201);
  });

  it('désactive un rayon sans perdre ses produits ni son historique', async () => {
    const off = await call('POST', `/catalog/aisles/${para}/status`, { status: 'archived' }, owner);
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ status: 'archived', productCount: 1 });
    const kept = await product(sirop);
    expect(kept).toMatchObject({ aisleId: para, aisleStatus: 'archived', shelf: 'E02' });

    // Le produit garde son rayon désactivé tant qu'on ne le change pas…
    const edit = await call(
      'POST',
      `/catalog/products/${sirop}`,
      {
        product: {
          name: 'Sirop toux',
          salePriceXof: 2_500,
          minStock: 3,
          aisleId: para,
          shelf: 'E02',
        },
        reason: 'Seuil',
      },
      owner,
    );
    expect(edit.status).toBe(200);
    // … mais un autre produit ne peut pas y être rangé.
    const refused = await call(
      'POST',
      `/catalog/products/${creme}`,
      {
        product: { name: 'Crème solaire', salePriceXof: 2_500, minStock: 1, aisleId: para },
        reason: 'Rangement',
      },
      owner,
    );
    expect(refused.status).toBe(400);

    const again = await call(
      'POST',
      `/catalog/aisles/${para}/status`,
      { status: 'archived' },
      owner,
    );
    expect(again.status).toBe(409);
    const on = await call('POST', `/catalog/aisles/${para}/status`, { status: 'active' }, owner);
    expect(on.status).toBe(200);

    const journal = await call('GET', `/catalog/products/${sirop}/history`, undefined, owner);
    expect(journal.status).toBe(200);
    expect((await product(sirop)).stock.total).toBe(12);
  });
});
