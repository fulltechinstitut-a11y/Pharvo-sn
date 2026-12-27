/**
 * Tests d'intégration de la passation de caisse et du rapport de journée (S8, ADR-0013).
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

interface Session {
  id: string;
  userName: string;
  drawerName: string;
  status: string;
  openingFloatXof: number;
  closingCountedXof: number | null;
  closingExpectedXof: number | null;
  closingGapXof: number | null;
}

describe.skipIf(!hasDb)('passation de caisse (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let a: BootstrapResult;
  let owner: string;
  let moussa: string;
  let mame: string;
  let pharmacist: string;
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

  const sell = (token: string, cash: number) =>
    call(
      'POST',
      '/sales',
      {
        clientSaleId: randomUUID(),
        lines: [{ productId: product.id, quantity: cash / 600, unitPriceXof: 600 }],
        payments: [{ method: 'cash', amountXof: cash }],
      },
      token,
    );

  const handover = (token: string, body: Record<string, unknown>) =>
    call(
      'POST',
      '/cash/sessions/current/handover',
      { clientHandoverId: randomUUID(), clientSessionId: randomUUID(), ...body },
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
      pharmacyName: 'Pharmacie du Marché (test S8)',
      ownerFullName: 'Khady Sow',
      ownerLogin: 'khady.sow',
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
    moussa = await employee('moussa.ba', 'Moussa Ba', 'cashier', '4826');
    mame = await employee('mame.faye', 'Mame Faye', 'cashier', '5173');
    pharmacist = await employee('awa.ndiaye', 'Awa Ndiaye', 'pharmacist', '7391');

    expect((await call('POST', '/cash/drawers', { name: 'Caisse 2' }, owner)).status).toBe(201);
    const drawers = (await call('GET', '/cash/drawers', undefined, owner)).body as unknown as {
      id: string;
      name: string;
    }[];
    for (const [token, name] of [
      [moussa, 'Caisse 1'],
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
      { name: 'Vitamine C 500', salePriceXof: 600, regulatory: { prescriptionRequired: false } },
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
    expect((await sell(moussa, 1200)).status).toBe(201);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
  });

  it('refuse un entrant mal identifié, le sortant lui-même, ou des comptes différents sans réserve', async () => {
    const counts = { outgoing: { countedXof: 11_000 }, incoming: { countedXof: 11_000 } };
    const badPin = await handover(moussa, {
      ...counts,
      incomingUser: { login: 'mame.faye', secret: '0000' },
    });
    expect(badPin.status).toBe(403);
    expect(badPin.body.message).toContain("l'entrant incorrect");
    const self = await handover(moussa, {
      ...counts,
      incomingUser: { login: 'moussa.ba', secret: '4826' },
    });
    expect(self.status).toBe(403);
    const noNote = await handover(moussa, {
      outgoing: { countedXof: 11_000 },
      incoming: { countedXof: 10_500 },
      incomingUser: { login: 'mame.faye', secret: '5173' },
    });
    expect(noNote.status).toBe(400);
    expect(noNote.body.message).toContain('expliquez la réserve');
    const busy = await handover(moussa, {
      ...counts,
      incomingUser: { login: 'awa.ndiaye', secret: '7391' },
    });
    expect(busy.status).toBe(409);
    expect(busy.body.message).toContain('déjà une session ouverte');
  });

  it('passe la caisse sans la fermer : écart au sortant, nouvelle session à l’entrant', async () => {
    const body = {
      clientHandoverId: randomUUID(),
      clientSessionId: randomUUID(),
      outgoing: { countedXof: 11_000, note: 'Fin de garde' },
      incoming: { countedXof: 11_000 },
      incomingUser: { login: 'mame.faye', secret: '5173' },
    };
    const r = await call('POST', '/cash/sessions/current/handover', body, moussa);
    expect(r.status).toBe(201);
    const {
      handover: h,
      closed,
      opened,
    } = r.body as unknown as {
      handover: { status: string; expectedXof: number; outgoingGapXof: number; toUserName: string };
      closed: Session;
      opened: Session;
    };
    expect(h).toMatchObject({
      status: 'accepted',
      expectedXof: 11_200,
      outgoingGapXof: -200,
      toUserName: 'Mame Faye',
    });
    expect(closed).toMatchObject({
      userName: 'Moussa Ba',
      status: 'closed',
      closingCountedXof: 11_000,
      closingExpectedXof: 11_200,
      closingGapXof: -200,
    });
    expect(opened).toMatchObject({
      id: body.clientSessionId,
      userName: 'Mame Faye',
      drawerName: 'Caisse 1',
      status: 'open',
      openingFloatXof: 11_000,
    });

    const again = await call('POST', '/cash/sessions/current/handover', body, moussa);
    expect(again.status).toBe(201);

    // Le sortant ne vend plus ; l'entrant vend sur le même poste, dans sa session.
    expect((await sell(moussa, 600)).body.code).toBe('cash_session_required');
    expect((await sell(mame, 600)).status).toBe(201);
    const current = (await call('GET', '/cash/sessions/current', undefined, mame))
      .body as unknown as Session & { totals: { expectedCashXof: number } };
    expect(current.id).toBe(body.clientSessionId);
    expect(current.totals.expectedCashXof).toBe(11_600);
  });

  it('accepte avec réserve quand les comptes diffèrent', async () => {
    const r = await handover(mame, {
      outgoing: { countedXof: 11_600 },
      incoming: { countedXof: 11_100, note: 'Il manque un billet de 500' },
      incomingUser: { login: 'moussa.ba', secret: '4826' },
    });
    expect(r.status).toBe(201);
    expect(r.body.handover).toMatchObject({
      status: 'reserved',
      outgoingGapXof: 0,
      countDifferenceXof: -500,
      incomingNote: 'Il manque un billet de 500',
    });
    expect((r.body.opened as unknown as Session).openingFloatXof).toBe(11_100);
  });

  it('liste les passations selon les droits', async () => {
    const list = await call('GET', '/cash/handovers', undefined, owner);
    expect(list.status).toBe(200);
    expect((list.body as unknown as { status: string }[]).map((h) => h.status)).toEqual([
      'reserved',
      'accepted',
    ]);
    expect((await call('GET', '/cash/handovers', undefined, moussa)).status).toBe(403);
  });

  it('produit le rapport de la journée sans fermer les caisses', async () => {
    expect((await call('GET', '/cash/day-report?day=2026-13-01', undefined, owner)).status).toBe(
      400,
    );
    expect((await call('GET', '/cash/day-report', undefined, moussa)).status).toBe(403);
    const r = await call('GET', `/cash/day-report?day=${dakarToday()}`, undefined, owner);
    expect(r.status).toBe(200);
    const rep = r.body as unknown as {
      sales: { count: number; totalXof: number; byMethod: Record<string, number> };
      sessions: (Session & { endedBy: string | null })[];
      handovers: unknown[];
      gaps: { count: number; shortXof: number };
      openNow: { count: number; expectedCashXof: number };
      openAnomalies: { count: number; gapXof: number };
    };
    expect(rep.sales).toMatchObject({ count: 2, totalXof: 1800 });
    expect(rep.sales.byMethod.cash).toBe(1800);
    expect(rep.handovers).toHaveLength(2);
    expect(rep.sessions.map((s) => [s.userName, s.endedBy])).toEqual(
      expect.arrayContaining([
        ['Moussa Ba', 'handover'],
        ['Mame Faye', 'handover'],
        ['Moussa Ba', null],
        ['Awa Ndiaye', null],
      ]),
    );
    expect(rep.gaps).toMatchObject({ count: 1, shortXof: 200 });
    expect(rep.openNow).toEqual({ count: 2, expectedCashXof: 11_100 + 10_000 });
    expect(rep.openAnomalies).toEqual({ count: 2, gapXof: -200 });
  });

  interface Anomaly {
    id: string;
    status: string;
    reason: string;
    responsibleUserName: string;
    incomingUserName: string | null;
    gapXof: number;
    reserved: boolean;
    initialNote: string | null;
    electronicGaps: Record<string, number> | null;
    events: { kind: string; note: string; userName: string }[];
  }
  const anomalies = async (token: string, query = '') =>
    (await call('GET', `/cash/anomalies${query}`, undefined, token)) as Res & {
      body: Anomaly[];
    };

  it('ouvre une anomalie pour l’écart du sortant et pour la réserve de l’entrant', async () => {
    const all = await anomalies(owner);
    expect(all.status).toBe(200);
    expect(
      all.body.map((a) => [a.reason, a.responsibleUserName, a.incomingUserName, a.status]),
    ).toEqual([
      ['Réserve de l’entrant', 'Mame Faye', 'Moussa Ba', 'open'],
      ['Manque en caisse', 'Moussa Ba', 'Mame Faye', 'open'],
    ]);
    expect(all.body[0]!.initialNote).toBe('Il manque un billet de 500');
    // Un caissier voit celles qui le concernent ; un pharmacien voit tout.
    expect((await anomalies(moussa)).body).toHaveLength(2);
    expect((await anomalies(pharmacist)).body).toHaveLength(2);
  });

  it('fait justifier par le responsable et clore par une personne habilitée', async () => {
    const gap = (await anomalies(owner)).body.find((a) => a.gapXof === -200)!;
    const by = (token: string, action: string, note: string) =>
      call('POST', `/cash/anomalies/${gap.id}/${action}`, { note }, token);

    expect((await by(mame, 'justify', 'Pas moi')).status).toBe(403);
    expect((await by(moussa, 'justify', 'ok')).status).toBe(400);
    const j = await by(moussa, 'justify', 'Monnaie rendue en trop à un client');
    expect(j.status).toBe(201);
    expect((j.body as unknown as Anomaly).events).toEqual([
      expect.objectContaining({ kind: 'justification', userName: 'Moussa Ba' }),
    ]);

    // Le caissier et le pharmacien sans délégation n'ont pas « Session de caisse — Valider ».
    expect((await by(moussa, 'resolve', 'Je clos moi-même')).status).toBe(403);
    expect((await by(pharmacist, 'resolve', 'Vu')).status).toBe(403);

    const r = await by(owner, 'resolve', 'Erreur de rendu admise, rappel fait à Moussa');
    expect(r.status).toBe(201);
    expect((r.body as unknown as Anomaly).status).toBe('resolved');
    expect((await by(owner, 'resolve', 'Encore')).status).toBe(409);
    expect((await by(moussa, 'justify', 'Trop tard')).status).toBe(409);

    expect((await anomalies(owner, '?status=open')).body.map((a) => a.reason)).toEqual([
      'Réserve de l’entrant',
    ]);
    expect((await anomalies(owner, '?status=resolved')).body).toHaveLength(1);
  });

  it('ouvre une anomalie à la fermeture avec écart, pas sans écart', async () => {
    const closed = await call(
      'POST',
      '/cash/sessions/current/close',
      { countedXof: 9_500, note: 'Pièces manquantes' },
      pharmacist,
    );
    expect(closed.status).toBe(201);
    const open = (await anomalies(owner, '?status=open')).body;
    expect(open.map((a) => [a.reason, a.responsibleUserName, a.incomingUserName])).toContainEqual([
      'Manque en caisse',
      'Awa Ndiaye',
      null,
    ]);
    const before = open.length;
    expect(
      (await call('POST', '/cash/sessions/current/close', { countedXof: 11_100 }, moussa)).status,
    ).toBe(201);
    expect((await anomalies(owner, '?status=open')).body).toHaveLength(before);
  });

  it('fait rapprocher Wave, Orange Money et carte par le sortant, à l’aveugle', async () => {
    const drawers = (await call('GET', '/cash/drawers', undefined, owner)).body as unknown as {
      id: string;
      name: string;
    }[];
    expect(
      (
        await call(
          'POST',
          '/cash/sessions',
          {
            clientSessionId: randomUUID(),
            drawerId: drawers.find((d) => d.name === 'Caisse 1')!.id,
            floatXof: 5_000,
          },
          mame,
        )
      ).status,
    ).toBe(201);
    const sale = await call(
      'POST',
      '/sales',
      {
        clientSaleId: randomUUID(),
        lines: [{ productId: product.id, quantity: 2, unitPriceXof: 600 }],
        payments: [{ method: 'wave', amountXof: 1_200, reference: 'WV-S8' }],
      },
      mame,
    );
    expect(sale.status).toBe(201);
    const counts = {
      incoming: { countedXof: 5_000 },
      incomingUser: { login: 'moussa.ba', secret: '4826' },
    };
    const missing = await handover(mame, { ...counts, outgoing: { countedXof: 5_000 } });
    expect(missing.status).toBe(400);
    expect(missing.body.message).toContain('Wave, Orange Money et carte');

    const r = await handover(mame, {
      ...counts,
      outgoing: { countedXof: 5_000, electronic: { wave: 1_000, orange_money: 0, card: 0 } },
    });
    expect(r.status).toBe(201);
    expect(r.body.handover).toMatchObject({ status: 'accepted', outgoingGapXof: 0 });
    expect((r.body.closed as unknown as { closingElectronic: unknown }).closingElectronic).toEqual({
      declared: { wave: 1_000, orange_money: 0, card: 0 },
      expected: { wave: 1_200, orange_money: 0, card: 0 },
      gaps: { wave: -200, orange_money: 0, card: 0 },
    });
    const open = (await anomalies(owner, '?status=open')).body;
    expect(open[0]).toMatchObject({
      reason: 'Écart Wave',
      responsibleUserName: 'Mame Faye',
      incomingUserName: 'Moussa Ba',
      gapXof: 0,
      electronicGaps: { wave: -200 },
    });
  });

  it('fait régler les shifts par le titulaire et découpe le rapport par shift', async () => {
    const shifts = [
      { name: 'Jour', start: '00:00' },
      { name: 'Après-midi', start: '12:00', days: [1, 2, 3, 4, 5] },
    ];
    expect((await call('POST', '/cash/settings/shifts', { shifts }, moussa)).status).toBe(403);
    expect(
      (
        await call(
          'POST',
          '/cash/settings/shifts',
          {
            shifts: [
              { name: 'Matin', start: '08:00' },
              { name: 'Nuit', start: '00:00' },
              { name: 'Soir', start: '16:00' },
            ],
          },
          owner,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await call(
          'POST',
          '/cash/settings/shifts',
          { shifts: [{ ...shifts[0], groupId: randomUUID() }] },
          owner,
        )
      ).body.message,
    ).toContain('Équipe introuvable');
    const saved = await call('POST', '/cash/settings/shifts', { shifts }, owner);
    expect(saved.status).toBe(201);
    const settings = (await call('GET', '/cash/settings', undefined, moussa)).body as unknown as {
      shifts: { name: string; days: number[]; groupId: string | null }[];
    };
    expect(settings.shifts).toEqual([
      { name: 'Jour', start: '00:00', groupId: null, days: [1, 2, 3, 4, 5, 6, 7] },
      { name: 'Après-midi', start: '12:00', groupId: null, days: [1, 2, 3, 4, 5] },
    ]);

    const r = await call('GET', `/cash/day-report?day=${dakarToday()}`, undefined, owner);
    expect(r.status).toBe(200);
    const rep = r.body as unknown as {
      period: { from: string };
      sales: { count: number; totalXof: number };
      shifts: { name: string; sales: { count: number; totalXof: number } }[];
    };
    expect(rep.period.from).toBe(`${dakarToday()}T00:00:00.000Z`);
    expect(rep.shifts.map((x) => x.name)).toEqual(['Jour', 'Après-midi']);
    expect(rep.shifts.reduce((n, x) => n + x.sales.count, 0)).toBe(rep.sales.count);
    expect(rep.shifts.reduce((n, x) => n + x.sales.totalXof, 0)).toBe(rep.sales.totalXof);

    // Journée de caisse au premier relais : 06:00 → 06:00 le lendemain.
    await call(
      'POST',
      '/cash/settings/shifts',
      { shifts: [{ name: 'Garde', start: '06:00' }] },
      owner,
    );
    const shifted = await call('GET', `/cash/day-report?day=${dakarToday()}`, undefined, owner);
    expect((shifted.body as unknown as { period: { from: string; to: string } }).period).toEqual({
      from: `${dakarToday()}T06:00:00.000Z`,
      to: new Date(Date.parse(`${dakarToday()}T06:00:00.000Z`) + 86_400_000).toISOString(),
    });
  });
});
