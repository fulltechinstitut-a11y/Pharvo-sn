/**
 * Tests d'intégration de la caisse H24 (S7) : API HTTP complète contre PostgreSQL.
 * Ignorés si DATABASE_URL n'est pas défini ; toujours exécutés en CI.
 */
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { dakarToday } from '@pharvo/domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { DatabaseService } from '../src/database/database.service';
import { BootstrapService, type BootstrapResult } from '../src/identity/bootstrap.service';
import { currentTotp } from '../src/identity/secrets';
import { acceptGivenPasswords } from './helpers';

const hasDb = Boolean(process.env.DATABASE_URL);

type Body = Record<string, unknown> & { code?: string; message?: string };
interface Res {
  status: number;
  body: Body & Body[];
}

interface Session {
  id: string;
  drawerName: string;
  userName: string;
  status: 'open' | 'closed';
  openingFloatXof: number;
  closingCountedXof: number | null;
  closingExpectedXof: number | null;
  closingGapXof: number | null;
  totals: {
    saleCount: number;
    salesTotalXof: number;
    byMethod: Record<string, number>;
    expectedCashXof: number;
  };
}

interface Drawer {
  id: string;
  name: string;
  status: string;
  openSession: { userName: string } | null;
}

describe.skipIf(!hasDb)('caisse H24 (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let a: BootstrapResult;
  let owner: string;
  let cashier: string;
  let pharmacist: string;
  let product: { id: string };
  let caisse1: string;
  let caisse2: string;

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

  const loginOn = async (device: { id: string; secret: string }, login: string) =>
    (
      await call('POST', '/auth/login', {
        deviceId: device.id,
        deviceSecret: device.secret,
        login,
        password: 'Equipe2026x',
      })
    ).body.token as string;

  async function employee(login: string, fullName: string, templateKey: string, pin: string) {
    const created = await call(
      'POST',
      '/users',
      { fullName, login, password: 'Equipe2026x', pin },
      owner,
    );
    expect(created.status).toBe(201);
    const roles = (await call('GET', '/roles', undefined, owner)).body as unknown as {
      id: string;
      templateKey: string | null;
    }[];
    const role = roles.find((r) => r.templateKey === templateKey)!;
    expect(
      (await call('POST', `/roles/${role.id}/assign`, { userId: created.body.id }, owner)).status,
    ).toBe(201);
    return loginOn(a.device, login);
  }

  const sell = (token: string, payments: Record<string, unknown>[], cashTenderedXof?: number) =>
    call(
      'POST',
      '/sales',
      {
        clientSaleId: randomUUID(),
        lines: [{ productId: product.id, quantity: 1, unitPriceXof: 1500 }],
        payments,
        ...(cashTenderedXof === undefined ? {} : { cashTenderedXof }),
      },
      token,
    );

  const current = async (token: string) =>
    (await call('GET', '/cash/sessions/current', undefined, token)).body as unknown as Session;

  beforeAll(async () => {
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    await app.init();
    acceptGivenPasswords(app);
    await app.getHttpAdapter().getInstance().ready();
    a = await app.get(BootstrapService).bootstrap({
      pharmacyName: 'Pharmacie de la Corniche (test S7)',
      ownerFullName: 'Ndeye Sarr',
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
    pharmacist = await employee('mame.faye', 'Mame Faye', 'pharmacist', '7391');

    const p = await call(
      'POST',
      '/catalog/products',
      {
        name: 'Vitamine C 500 mg',
        salePriceXof: 1500,
        regulatory: { prescriptionRequired: false },
      },
      owner,
    );
    product = p.body as unknown as { id: string };
    const expires = new Date(`${dakarToday()}T00:00:00Z`);
    expires.setUTCDate(expires.getUTCDate() + 300);
    expect(
      (
        await call(
          'POST',
          '/stock/lots',
          {
            productId: product.id,
            lotNumber: 'VITC-1',
            expiresOn: expires.toISOString().slice(0, 10),
            openingQuantity: 50,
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

  it("chaque officine démarre avec « Caisse 1 » ; le titulaire en ajoute d'autres", async () => {
    const drawers = (await call('GET', '/cash/drawers', undefined, owner))
      .body as unknown as Drawer[];
    expect(drawers.map((d) => d.name)).toEqual(['Caisse 1']);
    caisse1 = drawers[0]!.id;
    const created = await call('POST', '/cash/drawers', { name: 'Caisse 2' }, owner);
    expect(created.status).toBe(201);
    caisse2 = created.body.id as string;
    expect((await call('POST', '/cash/drawers', { name: 'caisse 2' }, owner)).status).toBe(409);
    expect((await call('POST', '/cash/drawers', { name: 'Caisse 3' }, cashier)).status).toBe(403);
  });

  it('délai de verrouillage : 10 min par défaut, réglable par le titulaire seul', async () => {
    expect((await call('GET', '/cash/settings', undefined, cashier)).body).toEqual({
      lockMinutes: 10,
      shifts: [],
    });
    expect((await call('POST', '/cash/settings', { lockMinutes: 7 }, cashier)).status).toBe(403);
    expect((await call('POST', '/cash/settings', { lockMinutes: 0 }, owner)).status).toBe(400);
    expect((await call('POST', '/cash/settings', { lockMinutes: 7 }, owner)).status).toBe(201);
    expect((await call('GET', '/cash/settings', undefined, cashier)).body).toEqual({
      lockMinutes: 7,
      shifts: [],
    });
  });

  it('pas de vente sans session de caisse ouverte', async () => {
    const r = await sell(cashier, [{ method: 'cash', amountXof: 1500 }]);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('cash_session_required');
  });

  it('ouvre une session : fonds initial, détail par coupure vérifié, renvoi sans doublon', async () => {
    const wrong = await call(
      'POST',
      '/cash/sessions',
      { clientSessionId: randomUUID(), drawerId: caisse1, floatXof: 20_000, count: { b10000: 1 } },
      cashier,
    );
    expect(wrong.status).toBe(400);

    const body = {
      clientSessionId: randomUUID(),
      drawerId: caisse1,
      floatXof: 20_000,
      count: { b10000: 1, b5000: 1, b2000: 2, p500: 2 },
    };
    const opened = await call('POST', '/cash/sessions', body, cashier);
    expect(opened.status).toBe(201);
    expect(opened.body).toMatchObject({
      drawerName: 'Caisse 1',
      userName: 'Ibou Diallo',
      status: 'open',
      openingFloatXof: 20_000,
    });
    const again = await call('POST', '/cash/sessions', body, cashier);
    expect(again.status).toBe(201);
    expect(again.body.id).toBe(opened.body.id);

    const second = await call(
      'POST',
      '/cash/sessions',
      { clientSessionId: randomUUID(), drawerId: caisse2, floatXof: 0 },
      cashier,
    );
    expect(second.status).toBe(409);
    expect(second.body.message).toContain('déjà une session ouverte');

    const taken = await call(
      'POST',
      '/cash/sessions',
      { clientSessionId: randomUUID(), drawerId: caisse1, floatXof: 0 },
      pharmacist,
    );
    expect(taken.status).toBe(409);
    expect(taken.body.message).toBe('« Caisse 1 » est déjà ouverte par Ibou Diallo');

    const drawers = (await call('GET', '/cash/drawers', undefined, owner))
      .body as unknown as Drawer[];
    expect(drawers.find((d) => d.id === caisse1)!.openSession?.userName).toBe('Ibou Diallo');
  });

  it('une caisse bloquée ne s’ouvre pas ; une caisse occupée ne se bloque pas', async () => {
    const busy = await call(
      'POST',
      `/cash/drawers/${caisse1}/status`,
      { status: 'maintenance', reason: 'Tiroir cassé' },
      owner,
    );
    expect(busy.status).toBe(409);
    expect(
      (
        await call(
          'POST',
          `/cash/drawers/${caisse2}/status`,
          { status: 'blocked', reason: 'Contrôle' },
          owner,
        )
      ).status,
    ).toBe(201);
    const blocked = await call(
      'POST',
      '/cash/sessions',
      { clientSessionId: randomUUID(), drawerId: caisse2, floatXof: 0 },
      pharmacist,
    );
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toBe('« Caisse 2 » est bloquée');
    expect(
      (
        await call(
          'POST',
          `/cash/drawers/${caisse2}/status`,
          { status: 'available', reason: 'Contrôle terminé' },
          owner,
        )
      ).status,
    ).toBe(201);
  });

  it('le fonds théorique suit les ventes en temps réel', async () => {
    // 1 500 F : 1 000 en espèces (2 000 remis, 1 000 rendus) et 500 par Wave.
    const r = await sell(
      cashier,
      [
        { method: 'cash', amountXof: 1000 },
        { method: 'wave', amountXof: 500, reference: 'WV-1' },
      ],
      2000,
    );
    expect(r.status).toBe(201);
    expect((await sell(cashier, [{ method: 'card', amountXof: 1500 }])).status).toBe(201);

    const s = await current(cashier);
    expect(s.totals).toEqual({
      saleCount: 2,
      salesTotalXof: 3000,
      byMethod: { cash: 1000, wave: 500, orange_money: 0, card: 1500, credit: 0 },
      repayments: {
        count: 0,
        totalXof: 0,
        byMethod: { cash: 0, wave: 0, orange_money: 0, card: 0 },
      },
      refunds: { count: 0, cashXof: 0 },
      movements: { count: 0, inXof: 0, outXof: 0, depositsXof: 0 },
      offlineUnrecorded: { count: 0, totalXof: 0, cashXof: 0 },
      expectedCashXof: 21_000,
    });
  });

  it('une session appartient à un seul poste', async () => {
    const dev = await call('POST', '/devices', { name: 'Comptoir 2', kind: 'pos' }, owner);
    const other = { id: (dev.body.device as { id: string }).id, secret: dev.body.secret as string };
    const elsewhere = await loginOn(other, 'ibou.diallo');
    const r = await sell(elsewhere, [{ method: 'cash', amountXof: 1500 }]);
    expect(r.status).toBe(409);
    expect(r.body.message).toContain('autre poste');
    const close = await call('POST', '/cash/sessions/current/close', { countedXof: 0 }, elsewhere);
    expect(close.status).toBe(409);
  });

  it('consultation : le pharmacien voit toutes les sessions, le caissier aucune liste', async () => {
    expect((await call('GET', '/cash/sessions', undefined, cashier)).status).toBe(403);
    const opened = await call(
      'POST',
      '/cash/sessions',
      { clientSessionId: randomUUID(), drawerId: caisse2, floatXof: 5_000 },
      pharmacist,
    );
    expect(opened.status).toBe(201);
    const list = (await call('GET', '/cash/sessions?status=open', undefined, pharmacist))
      .body as unknown as Session[];
    expect(list.map((s) => s.userName).sort()).toEqual(['Ibou Diallo', 'Mame Faye']);
  });

  it("la fermeture enregistre l'écart ; ensuite plus de vente sans nouvelle session", async () => {
    const counted = { countedXof: 20_500, count: { b10000: 2, p500: 1 }, note: 'Pièce manquante' };
    // Wave et carte encaissés : la fermeture exige leurs totaux (ADR-0015).
    const missing = await call('POST', '/cash/sessions/current/close', counted, cashier);
    expect(missing.status).toBe(400);
    expect(missing.body.message).toContain('Wave, Orange Money et carte');
    const closed = await call(
      'POST',
      '/cash/sessions/current/close',
      { ...counted, electronic: { wave: 500, orange_money: 0, card: 1_000 } },
      cashier,
    );
    expect(closed.status).toBe(201);
    expect(closed.body).toMatchObject({
      status: 'closed',
      closingCountedXof: 20_500,
      closingExpectedXof: 21_000,
      closingGapXof: -500,
      closingElectronic: {
        declared: { wave: 500, orange_money: 0, card: 1_000 },
        expected: { wave: 500, orange_money: 0, card: 1_500 },
        gaps: { wave: 0, orange_money: 0, card: -500 },
      },
    });
    expect((await sell(cashier, [{ method: 'cash', amountXof: 1500 }])).body.code).toBe(
      'cash_session_required',
    );
    expect(
      (await call('POST', '/cash/sessions/current/close', { countedXof: 0 }, cashier)).status,
    ).toBe(404);

    // Les ventes restent rattachées à la session fermée ; la caisse est de nouveau libre.
    const s = (await call('GET', `/cash/sessions/${closed.body.id as string}`, undefined, owner))
      .body as unknown as Session;
    expect(s.totals.saleCount).toBe(2);
    const reopened = await call(
      'POST',
      '/cash/sessions',
      { clientSessionId: randomUUID(), drawerId: caisse1, floatXof: 20_500 },
      cashier,
    );
    expect(reopened.status).toBe(201);
  });

  it('back-office : ouvre la caisse d’un poste, on y vend, puis on la ferme du back-office', async () => {
    const post = async (name: string) => {
      const d = await call('POST', '/devices', { name, kind: 'pos' }, owner);
      return { id: (d.body.device as { id: string }).id, secret: d.body.secret as string };
    };
    const comptoir = await post('Comptoir 3');
    const autre = await post('Comptoir 4');
    const mine = await employee('awa.ndiaye', 'Awa Ndiaye', 'cashier', '5937');
    const drawer = await call('POST', '/cash/drawers', { name: 'Caisse 34' }, owner);
    const listed = (await call('GET', '/cash/devices', undefined, mine)).body as unknown as {
      id: string;
      name: string;
    }[];
    expect(listed.map((d) => d.id)).toEqual(expect.arrayContaining([comptoir.id, autre.id]));
    expect(listed.map((d) => d.id)).not.toContain(a.device.id);

    const open = (token: string, deviceId: string) =>
      call(
        'POST',
        '/cash/sessions',
        { clientSessionId: randomUUID(), drawerId: drawer.body.id, deviceId, floatXof: 10_000 },
        token,
      );
    const atPost = await loginOn(comptoir, 'awa.ndiaye');
    const atOther = await loginOn(autre, 'awa.ndiaye');
    expect((await open(mine, randomUUID())).status).toBe(404);
    // Un poste de caisse n'ouvre pas la caisse d'un autre poste.
    expect((await open(atPost, autre.id)).status).toBe(409);
    const opened = await open(mine, comptoir.id);
    expect(opened.status).toBe(201);
    expect(opened.body).toMatchObject({ deviceId: comptoir.id, userName: 'Awa Ndiaye' });

    expect((await sell(atPost, [{ method: 'cash', amountXof: 1500 }])).status).toBe(201);
    expect((await sell(atOther, [{ method: 'cash', amountXof: 1500 }])).status).toBe(409);
    const close = { countedXof: 11_000 };
    expect((await call('POST', '/cash/sessions/current/close', close, atOther)).status).toBe(409);
    const closed = await call('POST', '/cash/sessions/current/close', close, mine);
    expect(closed.status).toBe(201);
    expect(closed.body).toMatchObject({ closingExpectedXof: 11_500, closingGapXof: -500 });
    const gaps = (await call('GET', '/cash/anomalies?status=open', undefined, mine))
      .body as unknown as { gapXof: number }[];
    expect(gaps.map((g) => g.gapXof)).toEqual([-500]);
  });

  it('back-office : sortie d’argent puis passation ; l’entrant vend sur le même poste', async () => {
    const d = await call('POST', '/devices', { name: 'Comptoir 5', kind: 'pos' }, owner);
    const poste = { id: (d.body.device as { id: string }).id, secret: d.body.secret as string };
    const d2 = await call('POST', '/devices', { name: 'Comptoir 6', kind: 'pos' }, owner);
    const ailleurs = {
      id: (d2.body.device as { id: string }).id,
      secret: d2.body.secret as string,
    };
    const sortant = await employee('fatou.sow', 'Fatou Sow', 'cashier', '2468');
    await employee('omar.fall', 'Omar Fall', 'cashier', '8642');
    const drawer = await call('POST', '/cash/drawers', { name: 'Caisse 35' }, owner);
    const opened = await call(
      'POST',
      '/cash/sessions',
      {
        clientSessionId: randomUUID(),
        drawerId: drawer.body.id,
        deviceId: poste.id,
        floatXof: 10_000,
      },
      sortant,
    );
    expect(opened.status).toBe(201);

    const settings = (await call('GET', '/cash/movements/settings', undefined, sortant)).body;
    const reason = (settings.reasons as { out: string[] }).out[0]!;
    const move = () => ({ clientMovementId: randomUUID(), kind: 'out', amountXof: 1_000, reason });
    const elsewhere = await loginOn(ailleurs, 'fatou.sow');
    expect((await call('POST', '/cash/movements', move(), elsewhere)).status).toBe(409);
    expect((await call('POST', '/cash/movements', move(), sortant)).status).toBe(201);
    expect((await current(sortant)).totals.expectedCashXof).toBe(9_000);

    const pass = (secret: string) => ({
      clientHandoverId: randomUUID(),
      clientSessionId: randomUUID(),
      outgoing: { countedXof: 9_000 },
      incomingUser: { login: 'omar.fall', secret },
      incoming: { countedXof: 9_000 },
    });
    const url = '/cash/sessions/current/handover';
    expect((await call('POST', url, pass('8642'), elsewhere)).status).toBe(409);
    expect((await call('POST', url, pass('0000'), sortant)).status).toBe(403);
    const done = await call('POST', url, pass('8642'), sortant);
    expect(done.status).toBe(201);
    expect(done.body.handover).toMatchObject({ deviceName: 'Comptoir 5', toUserName: 'Omar Fall' });
    expect(done.body.opened).toMatchObject({ deviceId: poste.id, openingFloatXof: 9_000 });
    const entrant = await loginOn(poste, 'omar.fall');
    expect((await sell(entrant, [{ method: 'cash', amountXof: 1500 }])).status).toBe(201);
  });

  it('registre des ventes : total du jour, ticket vérifié, ligne annulée mais gardée', async () => {
    const d = await call('POST', '/devices', { name: 'Comptoir 7', kind: 'pos' }, owner);
    const poste = { id: (d.body.device as { id: string }).id, secret: d.body.secret as string };
    await employee('aida.ndour', 'Aïda Ndour', 'cashier', '1357');
    const autre = await employee('modou.gaye', 'Modou Gaye', 'cashier', '9753');
    const aida = await loginOn(poste, 'aida.ndour');
    const drawer = await call('POST', '/cash/drawers', { name: 'Caisse 36' }, owner);
    const open = { clientSessionId: randomUUID(), drawerId: drawer.body.id, floatXof: 5_000 };
    expect((await call('POST', '/cash/sessions', open, aida)).status).toBe(201);
    const sale = await sell(aida, [{ method: 'cash', amountXof: 1500 }]);
    expect(sale.status).toBe(201);
    const sold = sale.body as unknown as { saleNo: number; totalXof: number };

    const today = new Date(Date.now()).toISOString().slice(0, 10);
    const line = (over: Record<string, unknown>) => ({
      clientEntryId: randomUUID(),
      day: today,
      customerName: '',
      customerPhone: '',
      items: 'Doliprane 500 x1',
      amountXof: sold.totalXof,
      paymentMethod: 'cash',
      ...over,
    });
    const add = (token: string, over: Record<string, unknown>) =>
      call('POST', '/sales-register', line(over), token);
    const read = async (token: string) => {
      const res = await call('GET', `/sales-register?day=${today}`, undefined, token);
      expect(res.status).toBe(200);
      return res.body as unknown as {
        everyone: boolean;
        entries: { id: string; ticketCheck: string | null; cancelReason: string | null }[];
        totals: { count: number; totalXof: number; byMethod: Record<string, number> };
        sales: { count: number; netXof: number };
      };
    };

    const id = randomUUID();
    const first = {
      clientEntryId: id,
      customerName: 'Client Fictif',
      customerPhone: '77 000 00 00',
      saleNo: sold.saleNo,
    };
    expect((await add(aida, first)).status).toBe(201);
    // Un renvoi du même envoi n'ajoute pas de seconde ligne.
    expect((await add(aida, first)).status).toBe(201);
    expect((await read(aida)).totals.totalXof).toBe(sold.totalXof);
    expect((await read(aida)).sales).toEqual({ count: 1, netXof: sold.totalXof });

    const wrong = await add(aida, { amountXof: 700, paymentMethod: 'wave', saleNo: sold.saleNo });
    const missing = await add(aida, { amountXof: 300, saleNo: 999_999 });
    expect([wrong.status, missing.status]).toEqual([201, 201]);
    const full = await read(aida);
    expect(full.entries.map((e) => e.ticketCheck)).toEqual(['match', 'different', 'missing']);
    expect(full.totals).toMatchObject({ count: 3, totalXof: sold.totalXof + 1_000 });
    expect(full.totals.byMethod.wave).toBe(700);

    // Refus : date future, montant nul, champ inconnu.
    expect((await add(aida, { day: '2999-01-01' })).status).toBe(400);
    expect((await add(aida, { amountXof: 0 })).status).toBe(400);
    expect((await add(aida, { tenantId: randomUUID() })).status).toBe(400);

    // Un collègue ne voit ni n'annule les lignes d'autrui ; le titulaire voit tout.
    const other = await read(autre);
    expect(other).toMatchObject({ everyone: false, entries: [], sales: { count: 0, netXof: 0 } });
    const cancel = (token: string, reason: string) =>
      call('POST', `/sales-register/${wrong.body.id as string}/cancel`, { reason }, token);
    expect((await cancel(autre, 'Erreur de saisie')).status).toBe(403);
    expect((await cancel(aida, 'x')).status).toBe(400);
    expect((await cancel(owner, 'Erreur de saisie')).status).toBe(201);
    expect((await cancel(owner, 'Erreur de saisie')).status).toBe(409);
    const all = await read(owner);
    expect(all.everyone).toBe(true);
    expect(all.entries.find((e) => e.id === wrong.body.id)?.cancelReason).toBe('Erreur de saisie');
    expect(all.totals).toMatchObject({ count: 2, totalXof: sold.totalXof + 300 });
    const days = await call('GET', '/sales-register/days', undefined, owner);
    expect(days.body[0]).toEqual({ day: today, count: 2, totalXof: sold.totalXof + 300 });

    // La base elle-même refuse de réécrire ou de supprimer une ligne ; la caisse n'a pas bougé.
    const db = app.get(DatabaseService);
    for (const sql of [
      'UPDATE sales_register_entries SET amount_xof = 1 WHERE id = $1',
      'DELETE FROM sales_register_entries WHERE id = $1',
    ]) {
      await expect(db.withTenant(a.tenantId, (c) => c.query(sql, [id]))).rejects.toThrow();
    }
    expect((await current(aida)).totals.expectedCashXof).toBe(5_000 + sold.totalXof);
  });
});
