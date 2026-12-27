/**
 * Tests d'intégration des entrées, sorties et dépôts de caisse (S9, ADR-0020) : API HTTP complète
 * contre PostgreSQL. Ignorés si DATABASE_URL n'est pas défini ; toujours exécutés en CI.
 */
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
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

interface Movement {
  id: string;
  kind: string;
  amountXof: number;
  reason: string;
  createdByName: string;
  approvedByName: string | null;
}

describe.skipIf(!hasDb)('mouvements de caisse (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let a: BootstrapResult;
  let owner: string;
  let cashier: string;
  let lead: string;
  let helper: string;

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

  const move = (token: string, body: Record<string, unknown>) =>
    call(
      'POST',
      '/cash/movements',
      { clientMovementId: randomUUID(), approver: null, ...body },
      token,
    );

  const expected = async (token: string) =>
    (await call('GET', '/cash/sessions/current', undefined, token)).body.totals as {
      expectedCashXof: number;
      movements: { count: number; inXof: number; outXof: number; depositsXof: number };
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
      pharmacyName: 'Pharmacie de Ouakam (test S9 caisse)',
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
      await role('Cheffe de shift caisse', [
        { module: 'cash_session', action: 'create', scope: 'own' },
        { module: 'cash_movement', action: 'create' },
        { module: 'cash_movement', action: 'validate', limits: { maxAmountXof: 20_000 } },
      ]),
    );
    helper = await employee(
      'ndeye.fall',
      'Ndeye Fall',
      await role('Aide sans mouvement', [
        { module: 'cash_session', action: 'create', scope: 'own' },
        { module: 'cash_movement', action: 'view' },
      ]),
    );

    expect((await call('POST', '/cash/drawers', { name: 'Caisse 2' }, owner)).status).toBe(201);
    expect((await call('POST', '/cash/drawers', { name: 'Caisse 3' }, owner)).status).toBe(201);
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
          floatXof: 30_000,
        },
        token,
      );
      expect(opened.status).toBe(201);
    }
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
  });

  it('donne les réglages par défaut et les laisse modifier au titulaire seul', async () => {
    const s = await call('GET', '/cash/movements/settings', undefined, cashier);
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ outAboveXof: 5_000 });
    expect((s.body.reasons as { out: string[] }).out).toContain('Petite dépense');
    expect((await call('POST', '/cash/movements/settings', s.body, cashier)).status).toBe(403);
  });

  it('une entrée et une petite sortie se font seules et entrent dans le fonds théorique', async () => {
    const entry = await move(cashier, {
      kind: 'in',
      amountXof: 50_000,
      reason: 'Apport de monnaie',
    });
    expect(entry.status).toBe(201);
    expect(entry.body).toMatchObject({ kind: 'in', amountXof: 50_000, approvedByName: null });
    const out = await move(cashier, { kind: 'out', amountXof: 3_000, reason: 'Petite dépense' });
    expect(out.status).toBe(201);
    const t = await expected(cashier);
    expect(t.movements).toEqual({ count: 2, inXof: 50_000, outXof: 3_000, depositsXof: 0 });
    expect(t.expectedCashXof).toBe(30_000 + 50_000 - 3_000);
  });

  it('refuse un motif inconnu, « Autre » sans commentaire et une caisse non ouverte', async () => {
    expect((await move(cashier, { kind: 'out', amountXof: 500, reason: 'Cadeau' })).status).toBe(
      400,
    );
    expect((await move(cashier, { kind: 'out', amountXof: 500, reason: 'Autre' })).status).toBe(
      400,
    );
    expect(
      (await move(owner, { kind: 'in', amountXof: 500, reason: 'Apport de monnaie' })).status,
    ).toBe(409);
  });

  it('au-delà du seuil, une sortie exige une autre personne habilitée', async () => {
    const body = { kind: 'deposit', amountXof: 15_000, reason: 'Dépôt au coffre' };
    const missing = await move(cashier, body);
    expect(missing.status).toBe(403);
    expect(missing.body.code).toBe('cash_movement_approval_required');
    // Le caissier lui-même, puis un compte sans le droit de valider : refusés.
    expect(
      (await move(cashier, { ...body, approver: { login: 'moussa.ba', secret: PIN } })).status,
    ).toBe(403);
    expect(
      (await move(cashier, { ...body, approver: { login: 'ndeye.fall', secret: PIN } })).status,
    ).toBe(403);
    expect(
      (await move(cashier, { ...body, approver: { login: 'awa.diop', secret: '0000' } })).status,
    ).toBe(403);
    const ok = await move(cashier, { ...body, approver: { login: 'awa.diop', secret: PIN } });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ kind: 'deposit', approvedByName: 'Awa Diop' });
    // Au-delà du plafond de la validatrice (20 000 F) : refusé.
    expect(
      (
        await move(cashier, {
          kind: 'deposit',
          amountXof: 25_000,
          reason: 'Versement à la banque',
          approver: { login: 'awa.diop', secret: PIN },
        })
      ).status,
    ).toBe(403);
    const t = await expected(cashier);
    expect(t.expectedCashXof).toBe(77_000 - 15_000);
  });

  it('une entrée ne demande jamais de seconde validation ; une sortie ne dépasse pas la caisse', async () => {
    expect(
      (await move(lead, { kind: 'in', amountXof: 40_000, reason: 'Complément de fonds' })).status,
    ).toBe(201);
    const tooMuch = await move(cashier, {
      kind: 'out',
      amountXof: 70_000,
      reason: 'Petite dépense',
      approver: { login: 'awa.diop', secret: PIN },
    });
    expect(tooMuch.status).toBe(400);
  });

  it('sans la permission, aucun mouvement', async () => {
    expect(
      (await move(helper, { kind: 'in', amountXof: 500, reason: 'Apport de monnaie' })).status,
    ).toBe(403);
  });

  it('un renvoi ne crée pas de doublon', async () => {
    const id = randomUUID();
    const body = { clientMovementId: id, kind: 'out', amountXof: 1_000, reason: 'Petite dépense' };
    expect((await move(cashier, body)).status).toBe(201);
    expect((await move(cashier, body)).status).toBe(201);
    const list = (await call('GET', '/cash/movements', undefined, cashier))
      .body as unknown as Movement[];
    expect(list.filter((m) => m.id === id)).toHaveLength(1);
    // Le caissier ne voit que les siens ; le titulaire voit tout.
    expect(list.every((m) => m.createdByName === 'Moussa Ba')).toBe(true);
    const all = (await call('GET', '/cash/movements', undefined, owner))
      .body as unknown as Movement[];
    expect(all.some((m) => m.createdByName === 'Awa Diop')).toBe(true);
  });

  it('le rapport de journée compte les mouvements ; ils sont figés', async () => {
    const r = (await call('GET', '/cash/day-report', undefined, owner)).body as unknown as {
      cashMovements: { count: number; inXof: number; outXof: number; depositsXof: number };
    };
    expect(r.cashMovements).toEqual({
      count: 5,
      inXof: 90_000,
      outXof: 4_000,
      depositsXof: 15_000,
    });
    const db = app.get(DatabaseService);
    await expect(
      db.withTenant(a.tenantId, (c) => c.query('UPDATE cash_movements SET amount_xof = 1')),
    ).rejects.toThrow();
  });
});
