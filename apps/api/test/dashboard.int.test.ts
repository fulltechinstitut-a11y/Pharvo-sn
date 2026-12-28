/**
 * Tests d'intégration du tableau de bord (S11, ADR-0025) : API HTTP complète contre
 * PostgreSQL. Ignorés si DATABASE_URL n'est pas défini ; toujours exécutés en CI.
 */
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import {
  dakarToday,
  type CompareResult,
  type DashboardView,
  type DrillRow,
  type InvestigationResult,
} from '@pharvo/domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { BootstrapService, type BootstrapResult } from '../src/identity/bootstrap.service';
import { currentTotp } from '../src/identity/secrets';
import { acceptGivenPasswords } from './helpers';

const hasDb = Boolean(process.env.DATABASE_URL);

interface Res {
  status: number;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

describe.skipIf(!hasDb)('tableau de bord (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let a: BootstrapResult;
  let owner: string;
  let ibou: string;
  let awa: string;
  let lead: string;
  let product: { id: string };
  let awaSaleId: string;
  let groupId: string;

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
    return { status: res.statusCode, body: res.body ? res.json() : {} };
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
    return { id: created.body.id as string, token: await login(l) };
  }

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
    return r.body as { id: string; saleNo: number };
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
      pharmacyName: 'Pharmacie de la Corniche (test S11)',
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

    const roles = (await call('GET', '/roles', undefined, owner)).body as {
      id: string;
      templateKey: string | null;
    }[];
    const role = (k: string) => roles.find((r) => r.templateKey === k)!.id;
    const ib = await employee('ibou.diallo', 'Ibou Diallo', role('cashier'));
    const aw = await employee('awa.ndiaye', 'Awa Ndiaye', role('cashier'));
    const ld = await employee('moussa.fall', 'Moussa Fall', role('shift_lead'));
    ibou = ib.token;
    awa = aw.token;
    lead = ld.token;

    // Équipe du matin : Moussa (responsable) et Ibou. Awa n'en fait pas partie.
    const g = await call('POST', '/groups', { name: 'Équipe du matin' }, owner);
    groupId = g.body.id as string;
    expect(g.status).toBe(201);
    for (const [userId, isLead] of [
      [ld.id, true],
      [ib.id, false],
    ] as const) {
      expect(
        (
          await call(
            'POST',
            `/groups/${g.body.id}/members`,
            // Affectation antérieure aux ventes : l'horloge du test est avancée (offset).
            { userId, isLead, startsAt: new Date(realNow() - 3_600_000).toISOString() },
            owner,
          )
        ).status,
      ).toBe(201);
    }

    expect((await call('POST', '/cash/drawers', { name: 'Caisse 2' }, owner)).status).toBe(201);
    const drawers = (await call('GET', '/cash/drawers', undefined, owner)).body as {
      id: string;
      name: string;
    }[];
    for (const [token, name] of [
      [ibou, 'Caisse 1'],
      [awa, 'Caisse 2'],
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
    product = p.body as { id: string };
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
    // Produit sans aucun stock : une rupture.
    expect(
      (
        await call(
          'POST',
          '/catalog/products',
          {
            name: 'Amoxicilline 1 g',
            salePriceXof: 2500,
            regulatory: { prescriptionRequired: false },
          },
          owner,
        )
      ).status,
    ).toBe(201);

    await sell(ibou, 2, [{ method: 'cash', amountXof: 1200 }]);
    await sell(ibou, 1, [{ method: 'wave', amountXof: 600, reference: 'WV-123' }]);
    awaSaleId = (await sell(awa, 1, [{ method: 'cash', amountXof: 600 }])).id;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
  });

  it('donne les chiffres de toute l’officine au titulaire, avec leurs badges', async () => {
    const r = await call('GET', '/dashboard', undefined, owner);
    expect(r.status).toBe(200);
    const v = r.body as DashboardView;
    expect(v.scope).toBe('all');
    expect(v.period.kind).toBe('day');
    expect(v.period.ongoing).toBe(true);
    expect(v.netRevenue).toMatchObject({ salesCount: 3, salesXof: 2400, netXof: 2400 });
    expect(v.payments.byMethod).toMatchObject({ cash: 1800, wave: 600, card: 0 });
    expect(v.cashBalance.sessions).toHaveLength(2);
    expect(v.cashBalance.openExpectedXof).toBe(20_000 + 1800);
    expect(v.stockouts.zero).toBe(1);
    expect(v.activity.reduce((t, x) => t + x.salesCount, 0)).toBe(3);
    expect(v.notDefinitive.net_revenue).toContain('Période en cours');
    expect(v.notDefinitive.cash_balance?.[0]).toMatch(/2 caisse/);
    expect(v.notDefinitive.stockouts).toBeUndefined();
  });

  it('limite le responsable d’équipe à son équipe', async () => {
    const v = (await call('GET', '/dashboard', undefined, lead)).body as DashboardView;
    expect(v.scope).toBe('team');
    expect(v.netRevenue).toMatchObject({ salesCount: 2, salesXof: 1800 });
    expect(v.cashBalance.sessions.map((s) => s.userName)).toEqual(['Ibou Diallo']);
    expect((await call('GET', `/operations/${awaSaleId}`, undefined, lead)).status).toBe(404);
  });

  it('ouvre un indicateur en trois clics : total, liste, opération', async () => {
    const list = await call('GET', '/dashboard/net_revenue/items', undefined, owner);
    expect(list.status).toBe(200);
    const rows = list.body as DrillRow[];
    expect(rows).toHaveLength(3);
    const awaRow = rows.find((x) => x.authorName === 'Awa Ndiaye')!;
    expect(awaRow.ref).toEqual({ kind: 'operation', id: awaSaleId });
    expect(awaRow.amountXof).toBe(600);
    expect(awaRow.deviceName).toBeTruthy();

    const op = await call('GET', `/operations/${awaSaleId}`, undefined, owner);
    expect(op.status).toBe(200);
    expect(op.body).toMatchObject({
      type: 'sale.create',
      label: 'Vente',
      authorName: 'Awa Ndiaye',
      drawerName: 'Caisse 2',
      amountXof: 600,
    });
    expect(op.body.sale.lines).toHaveLength(1);
    expect(op.body.history).toEqual([]);

    const payments = (await call('GET', '/dashboard/payments/items', undefined, owner))
      .body as DrillRow[];
    expect(payments.map((x) => x.label).some((l) => l.includes('Wave'))).toBe(true);
    const outs = (await call('GET', '/dashboard/stockouts/items', undefined, owner))
      .body as DrillRow[];
    expect(outs.map((x) => x.label)).toEqual(['Amoxicilline 1 g']);
    expect(outs[0]!.ref.kind).toBe('product');
  });

  it('refuse sans le droit et valide les paramètres', async () => {
    expect((await call('GET', '/dashboard', undefined, ibou)).status).toBe(403);
    expect((await call('GET', '/dashboard?period=year', undefined, owner)).status).toBe(400);
    expect((await call('GET', '/dashboard/inconnu/items', undefined, owner)).status).toBe(404);
    expect((await call('GET', '/operations/pas-un-id', undefined, owner)).status).toBe(404);
    const week = (await call('GET', '/dashboard?period=week', undefined, owner))
      .body as DashboardView;
    expect(week.netRevenue.salesCount).toBe(3);
    const before = (await call('GET', '/dashboard?day=2020-01-01', undefined, owner))
      .body as DashboardView;
    expect(before.netRevenue.salesCount).toBe(0);
    expect(before.period.ongoing).toBe(false);
  });
  describe('investigation', () => {
    const search = async (query: string, token = owner) => {
      const r = await call('GET', `/investigation/search?${query}`, undefined, token);
      expect(r.status).toBe(200);
      return r.body as InvestigationResult;
    };
    const sales = (x: InvestigationResult) => x.rows.filter((r) => r.type === 'sale.create');

    it('cherche sur les 7 dernières journées et filtre', async () => {
      const all = await search('');
      expect(all.truncated).toBe(false);
      expect(sales(all)).toHaveLength(3);
      expect(sales(await search('q=Ibou')).map((r) => r.authorName)).toEqual([
        'Ibou Diallo',
        'Ibou Diallo',
      ]);
      const wave = sales(await search('method=wave'));
      expect(wave).toHaveLength(1);
      expect(wave[0]!.detail).toMatch(/Ticket n° \d+/);
      expect(wave[0]!.sync).toBe('online');
      expect(sales(await search(`groupId=${groupId}`))).toHaveLength(2);
      expect(sales(await search(`productId=${product.id}`))).toHaveLength(3);
      expect(sales(await search('sync=offline'))).toHaveLength(0);
      expect(sales(await search('fromTime=00:00&toTime=23:59'))).toHaveLength(3);
      const byId = await search(`q=${awaSaleId}`);
      expect(byId.rows.map((r) => r.ref.id)).toEqual([awaSaleId]);
      expect(sales(await search('preset=discount'))).toHaveLength(0);
    });

    it('limite la période et la portée', async () => {
      expect(
        (
          await call(
            'GET',
            '/investigation/search?firstDay=2026-01-01&lastDay=2026-12-31',
            undefined,
            owner,
          )
        ).status,
      ).toBe(400);
      expect(
        (await call('GET', '/investigation/search?method=cheque', undefined, owner)).status,
      ).toBe(400);
      expect((await call('GET', '/investigation/search', undefined, ibou)).status).toBe(403);
      const team = await search('', lead);
      expect(sales(team).every((r) => r.authorName === 'Ibou Diallo')).toBe(true);
      expect(sales(team)).toHaveLength(2);
      const opts = (await call('GET', '/investigation/options', undefined, lead)).body as {
        users: { name: string }[];
      };
      expect(opts.users.map((u) => u.name).sort()).toEqual(['Ibou Diallo', 'Moussa Fall']);
    });

    it('compare les équipes sans imputer d’écart contesté', async () => {
      const byGroup = (await call('GET', '/investigation/compare?by=group', undefined, owner))
        .body as CompareResult;
      const team = byGroup.rows.find((r) => r.name === 'Équipe du matin')!;
      expect(team).toMatchObject({ salesCount: 2, salesXof: 1800 });
      const outside = byGroup.rows.find((r) => r.key === null)!;
      expect(outside).toMatchObject({ name: 'Sans équipe', salesCount: 1, salesXof: 600 });
      expect(byGroup.unattributedGaps).toEqual({ count: 0, gapXof: 0 });
      const byShift = (await call('GET', '/investigation/compare?by=shift', undefined, owner))
        .body as CompareResult;
      expect(byShift.rows.reduce((t, r) => t + r.salesCount, 0)).toBe(3);
      expect((await call('GET', '/investigation/compare?by=poste', undefined, owner)).status).toBe(
        400,
      );
    });

    it('totalise par personne et par poste, dans la portée du droit', async () => {
      const compare = async (by: string, token = owner) =>
        (await call('GET', `/investigation/compare?by=${by}`, undefined, token))
          .body as CompareResult;
      const people = await compare('user');
      expect(people.rows[0]).toMatchObject({ name: 'Ibou Diallo', salesCount: 2, salesXof: 1800 });
      expect(people.rows.find((r) => r.name === 'Awa Ndiaye')).toMatchObject({
        salesCount: 1,
        salesXof: 600,
      });
      // Une personne sans vente apparaît quand même, à zéro.
      expect(people.rows.find((r) => r.name === 'Moussa Fall')).toMatchObject({ salesCount: 0 });
      const team = await compare('user', lead);
      expect(team.rows.map((r) => r.name).sort()).toEqual(['Ibou Diallo', 'Moussa Fall']);

      const posts = await compare('device');
      const post = posts.rows.find((r) => r.key === a.device.id)!;
      expect(post).toMatchObject({ salesCount: 3, salesXof: 2400 });
      // Mêmes annulations, remises et écarts que par personne : rien n'est perdu ni compté deux fois.
      for (const k of [
        'reversalsXof',
        'discountsXof',
        'gapsCount',
        'shortXof',
        'overXof',
      ] as const) {
        const sum = (rows: CompareResult['rows']) => rows.reduce((t, r) => t + r[k], 0);
        expect(sum(posts.rows)).toBe(sum(people.rows));
      }
      expect((await compare('device', lead)).rows.reduce((t, r) => t + r.salesCount, 0)).toBe(2);
    });
  });
  describe('exports', () => {
    const download = async (url: string, token = owner) => {
      const res = await app.inject({
        method: 'GET',
        url: `/api${url}`,
        headers: { authorization: `Bearer ${token}` },
      });
      return {
        status: res.statusCode,
        type: String(res.headers['content-type'] ?? ''),
        disposition: String(res.headers['content-disposition'] ?? ''),
        body: res.rawPayload,
      };
    };

    it('exporte la recherche en CSV, Excel et PDF avec ses métadonnées', async () => {
      const csv = await download('/exports/investigation?format=csv&method=wave');
      expect(csv.status).toBe(200);
      expect(csv.type).toContain('text/csv');
      expect(csv.disposition).toMatch(/attachment; filename="pharvo-investigation-.+\.csv"/);
      const text = csv.body.toString('utf8');
      expect(text).toContain('Extrait par;Aminata Ba');
      expect(text).toContain('Filtres appliqués;Moyen de paiement : Wave');
      expect(text).toContain('Officine;Pharmacie de la Corniche (test S11)');
      expect(text).toContain('Lignes;1');

      const xlsx = await download('/exports/investigation?format=xlsx');
      expect(xlsx.status).toBe(200);
      expect(xlsx.body.subarray(0, 2).toString()).toBe('PK');
      const pdf = await download('/exports/compare?format=pdf&by=group');
      expect(pdf.status).toBe(200);
      expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-');
      const byUser = (await download('/exports/compare?format=csv&by=user')).body.toString('utf8');
      expect(byUser).toContain('Regroupement : par personne');
      expect(byUser).toMatch(/Ibou Diallo;2;1800;/);
      const ind = await download('/exports/dashboard/net_revenue?format=csv');
      expect(ind.status).toBe(200);
      expect(ind.body.toString('utf8')).toContain('Formule :');
    });

    it('exige le droit d’export, valide le format et trace chaque export', async () => {
      expect((await download('/exports/investigation?format=csv', lead)).status).toBe(403);
      expect((await download('/exports/investigation?format=doc')).status).toBe(400);
      expect((await download('/exports/dashboard/inconnu?format=csv')).status).toBe(404);
      const traced = await call('GET', '/investigation/search?q=Aminata', undefined, owner);
      const exports = (traced.body as InvestigationResult).rows.filter(
        (r) => r.type === 'report.export',
      );
      expect(exports.length).toBeGreaterThanOrEqual(4);
      expect(exports[0]!.label).toBe('Export de rapport');
    });
  });
});
