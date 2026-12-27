/**
 * Tests d'intégration de la régularisation de stock et de la casse avec seconde validation
 * (S9, ADR-0022) : API HTTP complète contre PostgreSQL. Ignorés si DATABASE_URL n'est pas
 * défini ; toujours exécutés en CI.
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

describe.skipIf(!hasDb)('régularisation de stock (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let a: BootstrapResult;
  let owner: string;
  let receiver: string;
  let awa: string;
  let ibou: string;
  let product: { id: string };
  let lot: string;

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

  const move = (token: string, type: string, quantity: number, reason = 'Recomptage du rayon') =>
    call('POST', '/stock/movements', { type, reason, lines: [{ lotId: lot, quantity }] }, token);

  const balance = async () => {
    const p = (await call('GET', `/catalog/products/${product.id}`, undefined, owner))
      .body as unknown as {
      stock: { total: number };
    };
    return p.stock.total;
  };

  const decide = (token: string, id: string, body: Record<string, unknown>) =>
    call('POST', `/stock/adjustment-requests/${id}/decision`, body, token);

  beforeAll(async () => {
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    await app.init();
    acceptGivenPasswords(app);
    await app.getHttpAdapter().getInstance().ready();
    a = await app.get(BootstrapService).bootstrap({
      pharmacyName: 'Pharmacie de Yoff (test S9 stock)',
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
    receiver = await employee(
      'ousmane.ba',
      'Ousmane Ba',
      roles.find((r) => r.templateKey === 'receiver')!.id,
    );
    awa = await employee(
      'awa.diop',
      'Awa Diop',
      await role('Responsable stock plafonnée', [
        { module: 'stock', action: 'view' },
        { module: 'stock', action: 'create' },
        { module: 'stock', action: 'validate', limits: { maxAmountXof: 50_000 } },
      ]),
    );
    ibou = await employee(
      'ibou.diallo',
      'Ibou Diallo',
      await role('Responsable stock', [
        { module: 'stock', action: 'view' },
        { module: 'stock', action: 'create' },
        { module: 'stock', action: 'validate' },
      ]),
    );

    const p = await call(
      'POST',
      '/catalog/products',
      { name: 'Sirop toux', salePriceXof: 2_000, regulatory: { prescriptionRequired: false } },
      owner,
    );
    expect(p.status).toBe(201);
    product = p.body as unknown as { id: string };
    const d = new Date(`${dakarToday()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 300);
    const l = await call(
      'POST',
      '/stock/lots',
      {
        productId: product.id,
        lotNumber: 'SIR-1',
        expiresOn: d.toISOString().slice(0, 10),
        openingQuantity: 100,
      },
      owner,
    );
    expect(l.status).toBe(201);
    lot = l.body.lotId as string;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
  });

  it('sous le seuil avec « Stock — Valider » : direct ; sans ce droit : en attente', async () => {
    const direct = await move(awa, 'adjustment', -2);
    expect(direct.status).toBe(201);
    expect(direct.body.pending).toBeUndefined();
    expect(await balance()).toBe(98);

    const asked = await move(receiver, 'adjustment', 1);
    expect(asked.status).toBe(201);
    expect(asked.body).toMatchObject({ pending: true, amountXof: 2_000 });
    expect(await balance()).toBe(98);
  });

  it('casse au-delà du seuil : validée par une autre personne, le stock bouge alors', async () => {
    const asked = await move(awa, 'breakage', -6, 'Carton tombé');
    expect(asked.status).toBe(201);
    expect(asked.body).toMatchObject({ pending: true, amountXof: 12_000 });
    const id = asked.body.requestId as string;
    expect(await balance()).toBe(98);

    const pending = await call('GET', '/stock/adjustment-requests?status=pending', undefined, ibou);
    expect(pending.status).toBe(200);
    expect(pending.body.map((r) => r.id)).toContain(id);

    expect((await decide(awa, id, { decision: 'approve' })).status).toBe(403);
    expect((await decide(receiver, id, { decision: 'approve' })).status).toBe(403);
    const ok = await decide(ibou, id, { decision: 'approve' });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ status: 'approved', decidedByName: 'Ibou Diallo' });
    expect(await balance()).toBe(92);
    expect((await decide(ibou, id, { decision: 'approve' })).status).toBe(409);

    // Le mouvement reste attribué à la personne qui l'a demandé.
    const moves = (await call('GET', '/stock/movements?type=breakage', undefined, owner))
      .body as unknown as { authorName: string; quantity: number }[];
    expect(moves[0]).toMatchObject({ authorName: 'Awa Diop', quantity: -6 });
  });

  it('un refus demande un commentaire et ne touche pas au stock', async () => {
    const asked = await move(receiver, 'adjustment', -3);
    const id = asked.body.requestId as string;
    expect((await decide(ibou, id, { decision: 'reject' })).status).toBe(400);
    const no = await decide(ibou, id, { decision: 'reject', comment: 'Recompter d’abord' });
    expect(no.status).toBe(201);
    expect(no.body.status).toBe('rejected');
    expect(await balance()).toBe(92);
  });

  it('le plafond du validateur s’applique ; le stock est revérifié à la validation', async () => {
    const big = await move(ibou, 'breakage', -30, 'Dégât des eaux');
    expect(big.body).toMatchObject({ pending: true, amountXof: 60_000 });
    const id = big.body.requestId as string;
    expect((await decide(awa, id, { decision: 'approve' })).status).toBe(403);

    // Le stock baisse entre la demande et la validation : la sortie n'est plus possible.
    expect((await move(owner, 'adjustment', -70, 'Inventaire tournant')).status).toBe(201);
    expect(await balance()).toBe(22);
    expect((await decide(owner, id, { decision: 'approve' })).status).toBe(409);
    expect(await balance()).toBe(22);
  });

  it('le seuil se règle par le titulaire', async () => {
    const s = await call('GET', '/stock/adjustments/settings', undefined, receiver);
    expect(s.body).toEqual({ aboveXof: 10_000 });
    expect(
      (await call('POST', '/stock/adjustments/settings', { aboveXof: 50_000 }, awa)).status,
    ).toBe(403);
    expect(
      (await call('POST', '/stock/adjustments/settings', { aboveXof: 50_000 }, owner)).status,
    ).toBe(201);
    const direct = await move(awa, 'breakage', -6, 'Carton tombé');
    expect(direct.status).toBe(201);
    expect(direct.body.pending).toBeUndefined();
    expect(await balance()).toBe(16);
    // Sans « Stock — Valider », une régularisation attend toujours, même sous le seuil.
    expect((await move(receiver, 'adjustment', -1)).body.pending).toBe(true);
  });
});
