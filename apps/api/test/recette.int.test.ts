/**
 * Recette du MVP (PRD §18 ; S12, 2e lot ; ADR-0029) : fraude et contournement, concurrence
 * multi-postes, panne électrique et charge, sur l'API HTTP complète contre PostgreSQL. Les
 * coupures d'Internet sont couvertes par offline-outage.int.test.ts (S10), le redémarrage du poste
 * par apps/pos/src/offline/Coupure.test.ts. Ignorés si DATABASE_URL n'est pas défini ; toujours
 * exécutés en CI.
 */
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { dakarToday } from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { DatabaseService } from '../src/database/database.service';
import { BootstrapService, type BootstrapResult } from '../src/identity/bootstrap.service';
import { currentTotp } from '../src/identity/secrets';
import { JournalService } from '../src/journal/journal.service';
import { acceptGivenPasswords } from './helpers';

const hasDb = Boolean(process.env.DATABASE_URL);
const POSTES = 10;
const SALES_PER_POSTE = 15;
const CATALOG_SIZE = 5_000;

type Body = Record<string, unknown> & { code?: string; message?: string };
interface Res {
  status: number;
  body: Body & Body[];
  ms: number;
}

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((x, y) => x - y);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
};

describe.skipIf(!hasDb)('recette MVP §18 (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let a: BootstrapResult;
  let b: BootstrapResult;
  let owner: string;
  let ownerB: string;
  let validator: string;
  const postes: { device: { id: string; secret: string }; token: string; userId: string }[] = [];
  let lastBox = { id: '', price: 900 };
  let plenty = { id: '', price: 1_000 };
  let firstSaleId = '';
  let spareDrawer = '';

  const realNow = Date.now.bind(Date);
  let offset = 0;

  async function call(
    method: 'GET' | 'POST',
    url: string,
    body?: unknown,
    token?: string,
  ): Promise<Res> {
    const t0 = performance.now();
    const res = await app.inject({
      method,
      url: `/api${url}`,
      payload: body === undefined ? undefined : (body as Record<string, unknown>),
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    return {
      status: res.statusCode,
      body: res.body ? (res.json() as Res['body']) : ({} as Res['body']),
      ms: performance.now() - t0,
    };
  }

  async function ownerLogin(r: BootstrapResult): Promise<string> {
    const token = (
      await call('POST', '/auth/login', {
        deviceId: r.device.id,
        deviceSecret: r.device.secret,
        login: r.owner.login,
        password: r.owner.temporaryPassword,
      })
    ).body.token as string;
    const secret = (await call('POST', '/auth/mfa/setup', undefined, token)).body.secret as string;
    offset += 30_000;
    await call('POST', '/auth/mfa/activate', { code: currentTotp(secret, Date.now()) }, token);
    return token;
  }

  const sale = (
    lines: { id: string; price: number; quantity: number }[],
    clientSaleId = randomUUID(),
  ) => {
    const total = lines.reduce((s, l) => s + l.price * l.quantity, 0);
    return {
      clientSaleId,
      lines: lines.map((l) => ({ productId: l.id, quantity: l.quantity, unitPriceXof: l.price })),
      payments: [{ method: 'cash', amountXof: total }],
    };
  };

  const stockOf = async (id: string) =>
    (
      (await call('GET', `/catalog/products/${id}`, undefined, owner)).body as unknown as {
        stock: { total: number };
      }
    ).stock.total;

  const asApp = <T>(tenantId: string, fn: (c: PoolClient) => Promise<T>) =>
    app.get(DatabaseService).withTenant(tenantId, fn);

  async function product(token: string, name: string, price: number, qty: number) {
    const p = await call('POST', '/catalog/products', { name, salePriceXof: price }, token);
    expect(p.status).toBe(201);
    const id = p.body.id as string;
    const d = new Date(`${dakarToday()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 400);
    const l = await call(
      'POST',
      '/stock/lots',
      {
        productId: id,
        lotNumber: `L-${name}`,
        expiresOn: d.toISOString().slice(0, 10),
        openingQuantity: qty,
      },
      token,
    );
    expect(l.status).toBe(201);
    return { id, price };
  }

  beforeAll(async () => {
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    await app.init();
    acceptGivenPasswords(app);
    await app.getHttpAdapter().getInstance().ready();
    a = await app.get(BootstrapService).bootstrap({
      pharmacyName: 'Pharmacie de la Médina (recette S12)',
      ownerFullName: 'Fatou Kane',
      ownerLogin: 'fatou.kane',
    });
    b = await app.get(BootstrapService).bootstrap({
      pharmacyName: 'Pharmacie voisine (recette S12)',
      ownerFullName: 'Omar Fall',
      ownerLogin: 'omar.fall',
    });
    owner = await ownerLogin(a);
    ownerB = await ownerLogin(b);

    const roles = (await call('GET', '/roles', undefined, owner)).body as unknown as {
      id: string;
      templateKey: string | null;
    }[];
    const cashierRole = roles.find((r) => r.templateKey === 'cashier')!.id;
    const validatorRole = await call(
      'POST',
      '/roles',
      {
        name: 'Responsable (recette)',
        permissions: [
          { module: 'stock', action: 'view' },
          { module: 'stock', action: 'create' },
          { module: 'stock', action: 'validate', limits: { maxAmountXof: 1_000_000 } },
          { module: 'cancellation', action: 'validate' },
        ],
      },
      owner,
    );
    expect(validatorRole.status).toBe(201);

    // Dix postes de caisse, dix caissiers, dix caisses ; plus une caisse libre.
    for (let i = 2; i <= POSTES + 1; i++) {
      expect((await call('POST', '/cash/drawers', { name: `Caisse ${i}` }, owner)).status).toBe(
        201,
      );
    }
    const drawers = (await call('GET', '/cash/drawers', undefined, owner)).body as unknown as {
      id: string;
      name: string;
    }[];
    const drawerOf = (n: number) => drawers.find((d) => d.name === `Caisse ${n}`)!.id;
    spareDrawer = drawerOf(POSTES + 1);
    for (let i = 0; i < POSTES; i++) {
      const dev = await call('POST', '/devices', { name: `Comptoir ${i + 1}`, kind: 'pos' }, owner);
      expect(dev.status).toBe(201);
      const device = {
        id: (dev.body.device as { id: string }).id,
        secret: dev.body.secret as string,
      };
      const login = `caissier.${i + 1}`;
      const created = await call(
        'POST',
        '/users',
        { fullName: `Caissier ${i + 1}`, login, password: 'Equipe2026x', pin: '4826' },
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
      expect(token).toBeTruthy();
      postes.push({ device, token, userId: created.body.id as string });
      // Les deux derniers postes ouvrent leur caisse plus tard (course sur la caisse libre).
      if (i < POSTES - 2) {
        const opened = await call(
          'POST',
          '/cash/sessions',
          { clientSessionId: randomUUID(), drawerId: drawerOf(i + 1), floatXof: 10_000 },
          token,
        );
        expect(opened.status).toBe(201);
      }
    }
    const v = await call(
      'POST',
      '/users',
      { fullName: 'Awa Responsable', login: 'awa.resp', password: 'Equipe2026x', pin: '4826' },
      owner,
    );
    await call(
      'POST',
      `/roles/${validatorRole.body.id as string}/assign`,
      { userId: v.body.id },
      owner,
    );
    validator = (
      await call('POST', '/auth/login', {
        deviceId: a.device.id,
        deviceSecret: a.device.secret,
        login: 'awa.resp',
        password: 'Equipe2026x',
      })
    ).body.token as string;

    lastBox = await product(owner, 'Dernière boîte', 900, 1);
    plenty = await product(owner, 'Paracétamol recette', 1_000, 100_000);
    const first = await call(
      'POST',
      '/sales',
      sale([{ ...plenty, quantity: 2 }]),
      postes[0]!.token,
    );
    expect(first.status).toBe(201);
    firstSaleId = first.body.id as string;
  }, 180_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
  });

  // --- Fraude et contournement ------------------------------------------------------------------

  describe('fraude et contournement', () => {
    it('appel d’API sans permission : refusé et journalisé', async () => {
      const cashier = postes[0]!.token;
      expect(
        (
          await call(
            'POST',
            '/stock/movements',
            {
              type: 'adjustment',
              reason: 'Je corrige',
              lines: [{ lotId: randomUUID(), quantity: 5 }],
            },
            cashier,
          )
        ).status,
      ).toBe(403);
      expect((await call('POST', '/roles', { name: 'Moi', permissions: [] }, cashier)).status).toBe(
        403,
      );
      expect((await call('GET', '/access-log', undefined, cashier)).status).toBe(403);
      expect(
        (await call('POST', '/inventories', { label: 'Tout', locations: null }, cashier)).status,
      ).toBe(403);
      const log = (await call('GET', '/access-log?limit=50', undefined, owner)).body as unknown as {
        event: string;
        userId: string | null;
      }[];
      const denied = log.filter(
        (e) => e.event === 'access.denied' && e.userId === postes[0]!.userId,
      );
      expect(denied.length).toBeGreaterThanOrEqual(4);
    });

    it('auto-validation : une demande ne se valide jamais par son auteur', async () => {
      // Le responsable plafonné demande une régularisation au-delà de son plafond…
      const lot = (
        (await call('GET', `/catalog/products/${plenty.id}`, undefined, owner)).body as unknown as {
          lots: { id: string }[];
        }
      ).lots[0]!.id;
      const asked = await call(
        'POST',
        '/stock/movements',
        { type: 'adjustment', reason: 'Recomptage', lines: [{ lotId: lot, quantity: -2_000 }] },
        validator,
      );
      expect(asked.status).toBe(201);
      expect(asked.body.pending).toBe(true);
      // … et ne peut pas la valider lui-même.
      const self = await call(
        'POST',
        `/stock/adjustment-requests/${asked.body.requestId as string}/decision`,
        { decision: 'approve' },
        validator,
      );
      expect(self.status).toBe(403);
      expect(self.body.message).toContain('propre demande');
      await call(
        'POST',
        `/stock/adjustment-requests/${asked.body.requestId as string}/decision`,
        { decision: 'reject', comment: 'Recette' },
        owner,
      );
    });

    it('tentative de modifier un solde : aucune donnée financière ou de stock ne se réécrit', async () => {
      const attempts: [string, string][] = [
        ['journal', 'UPDATE operations SET amount_xof = 1'],
        ['journal (suppression)', 'DELETE FROM operations'],
        ['mouvements de stock', 'UPDATE stock_movements SET quantity = quantity + 100'],
        ['mouvements de stock (suppression)', 'DELETE FROM stock_movements'],
        ['ventes', 'UPDATE sales SET total_xof = 1'],
        ['paiements', 'UPDATE sale_payments SET amount_xof = 1'],
        ['fonds de caisse', 'UPDATE cash_sessions SET opening_float_xof = 999999'],
        ['crédit client', 'UPDATE customer_credit_entries SET amount_xof = 0'],
        ['comptages d’inventaire', 'UPDATE inventory_counts SET counted_qty = 0'],
      ];
      for (const [what, sql] of attempts) {
        await expect(
          asApp(a.tenantId, (c) => c.query(sql)),
          `${what} : la base doit refuser`,
        ).rejects.toThrow();
      }
      // Par l'API : un prix plus bas que le catalogue ou un paiement incomplet sont refusés.
      const cheap = await call(
        'POST',
        '/sales',
        sale([{ id: plenty.id, price: 1, quantity: 1 }]),
        postes[0]!.token,
      );
      expect(cheap.status).toBeGreaterThanOrEqual(400);
      expect(cheap.status).toBeLessThan(500);
      const short = sale([{ ...plenty, quantity: 3 }]);
      short.payments[0]!.amountXof = 1_000;
      expect((await call('POST', '/sales', short, postes[0]!.token)).status).toBe(400);
      expect((await app.get(JournalService).verify(a.tenantId)).ok).toBe(true);
    });

    it('jeton falsifié ou révoqué : refusé', async () => {
      const t = postes[1]!.token;
      const forged = t.slice(0, -3) + (t.endsWith('aaa') ? 'bbb' : 'aaa');
      expect((await call('GET', '/auth/me', undefined, forged)).status).toBe(401);
      expect((await call('GET', '/auth/me', undefined, 'n.importe.quoi')).status).toBe(401);
      // Identifiants valides mais présentés depuis le poste d'une autre officine.
      expect(
        (
          await call('POST', '/auth/login', {
            deviceId: b.device.id,
            deviceSecret: b.device.secret,
            login: 'caissier.2',
            password: 'Equipe2026x',
          })
        ).status,
      ).toBe(401);
    });

    it('accès à une autre officine : rien n’est visible ni utilisable', async () => {
      expect((await call('GET', `/catalog/products/${plenty.id}`, undefined, ownerB)).status).toBe(
        404,
      );
      expect((await call('GET', `/sales/${firstSaleId}`, undefined, ownerB)).status).toBe(404);
      const list = (await call('GET', '/catalog/products', undefined, ownerB)).body as unknown as {
        id: string;
      }[];
      expect(list.some((p) => p.id === plenty.id)).toBe(false);
      // En base, la politique d'isolement masque les lignes de la première officine.
      const seen = await asApp(b.tenantId, (c) =>
        c.query('SELECT count(*)::int AS n FROM sales WHERE id = $1', [firstSaleId]),
      );
      expect(seen.rows[0].n).toBe(0);
      // Écrire dans la première officine depuis la seconde : refusé par la base.
      await expect(
        asApp(b.tenantId, (c) =>
          c.query(
            `INSERT INTO products (tenant_id, name, sale_price_xof, created_by, updated_by)
             VALUES ($1, 'Produit intrus', 1, $2, $2)`,
            [a.tenantId, a.owner.id],
          ),
        ),
      ).rejects.toThrow();
    });
  });

  // --- Concurrence multi-postes ------------------------------------------------------------------

  describe('concurrence multi-postes', () => {
    it('dernier article vendu sur deux postes au même instant : une seule vente passe', async () => {
      const [r1, r2] = await Promise.all([
        call('POST', '/sales', sale([{ ...lastBox, quantity: 1 }]), postes[0]!.token),
        call('POST', '/sales', sale([{ ...lastBox, quantity: 1 }]), postes[1]!.token),
      ]);
      expect([r1.status, r2.status].sort()).toEqual([201, 409]);
      expect([r1, r2].find((r) => r.status === 409)!.body.code).toBe('stock_conflict');
      expect(await stockOf(lastBox.id)).toBe(0);
    });

    it('deux sessions ouvertes au même instant sur la même caisse : une seule s’ouvre', async () => {
      const [x, y] = (await Promise.all(
        [postes[POSTES - 2]!, postes[POSTES - 1]!].map((p) =>
          call(
            'POST',
            '/cash/sessions',
            { clientSessionId: randomUUID(), drawerId: spareDrawer, floatXof: 5_000 },
            p.token,
          ),
        ),
      )) as [Res, Res];
      expect([x.status, y.status].sort()).toEqual([201, 409]);
      // Le perdant ouvre la caisse 1, restée libre.
      const drawers = (await call('GET', '/cash/drawers', undefined, owner)).body as unknown as {
        id: string;
        name: string;
      }[];
      const loser = x.status === 409 ? postes[POSTES - 2]! : postes[POSTES - 1]!;
      const retry = await call(
        'POST',
        '/cash/sessions',
        {
          clientSessionId: randomUUID(),
          drawerId: drawers.find((d) => d.name === `Caisse ${POSTES - 1}`)!.id,
          floatXof: 5_000,
        },
        loser.token,
      );
      expect(retry.status).toBe(201);
    });

    it('la même vente envoyée cinq fois en parallèle n’est enregistrée qu’une fois', async () => {
      const before = await stockOf(plenty.id);
      const body = sale([{ ...plenty, quantity: 1 }]);
      const all = await Promise.all(
        Array.from({ length: 5 }, () => call('POST', '/sales', body, postes[2]!.token)),
      );
      expect(all.every((r) => r.status === 201)).toBe(true);
      expect(new Set(all.map((r) => r.body.saleNo)).size).toBe(1);
      expect(await stockOf(plenty.id)).toBe(before - 1);
    });

    it('une demande validée par deux personnes au même instant n’est appliquée qu’une fois', async () => {
      const lot = (
        (await call('GET', `/catalog/products/${plenty.id}`, undefined, owner)).body as unknown as {
          lots: { id: string }[];
        }
      ).lots[0]!.id;
      const asked = await call(
        'POST',
        '/stock/movements',
        { type: 'adjustment', reason: 'Recomptage', lines: [{ lotId: lot, quantity: -1_500 }] },
        validator,
      );
      expect(asked.body.pending).toBe(true);
      const before = await stockOf(plenty.id);
      const second = await call(
        'POST',
        '/users',
        {
          fullName: 'Second Responsable',
          login: 'second.resp',
          password: 'Equipe2026x',
          pin: '4826',
        },
        owner,
      );
      const roles = (await call('GET', '/roles', undefined, owner)).body as unknown as {
        id: string;
        name: string;
      }[];
      await call(
        'POST',
        `/roles/${roles.find((r) => r.name === 'Responsable (recette)')!.id}/assign`,
        { userId: second.body.id },
        owner,
      );
      const other = (
        await call('POST', '/auth/login', {
          deviceId: a.device.id,
          deviceSecret: a.device.secret,
          login: 'second.resp',
          password: 'Equipe2026x',
        })
      ).body.token as string;
      const url = `/stock/adjustment-requests/${asked.body.requestId as string}/decision`;
      const [d1, d2] = await Promise.all([
        call('POST', url, { decision: 'approve' }, owner),
        call('POST', url, { decision: 'approve' }, other),
      ]);
      expect([d1.status, d2.status].sort()).toEqual([201, 409]);
      expect(await stockOf(plenty.id)).toBe(before - 1_500);
    });
  });

  // --- Panne électrique ----------------------------------------------------------------------------

  describe('panne électrique', () => {
    it('coupure du serveur au milieu d’une vente : rien d’enregistré, le renvoi passe une fois', async () => {
      const db = app.get(DatabaseService);
      const original = db.withTenant.bind(db);
      const before = await stockOf(plenty.id);
      const body = sale([{ ...plenty, quantity: 4 }]);
      // La transaction de la vente écrit tout, puis le courant tombe avant la validation
      // (COMMIT). Les autres transactions (authentification, droits) passent normalement.
      let armed = true;
      const spy = vi.spyOn(db, 'withTenant').mockImplementation((tenantId, fn) =>
        original(tenantId, async (c) => {
          const result = await fn(c);
          if (armed) {
            const written = await c.query('SELECT 1 FROM sales WHERE id = $1', [body.clientSaleId]);
            if (written.rowCount) {
              armed = false;
              throw new Error('Coupure de courant simulée');
            }
          }
          return result;
        }),
      );
      const cut = await call('POST', '/sales', body, postes[3]!.token);
      expect(cut.status).toBe(500);
      spy.mockRestore();
      expect(armed).toBe(false);
      expect(await stockOf(plenty.id)).toBe(before);
      const found = await asApp(a.tenantId, (c) =>
        c.query('SELECT count(*)::int AS n FROM sales WHERE id = $1', [body.clientSaleId]),
      );
      expect(found.rows[0].n).toBe(0);
      // Au retour du courant, le poste renvoie la même vente : elle passe, une seule fois.
      const again = await call('POST', '/sales', body, postes[3]!.token);
      expect(again.status).toBe(201);
      expect(await call('POST', '/sales', body, postes[3]!.token)).toMatchObject({ status: 201 });
      expect(await stockOf(plenty.id)).toBe(before - 4);
      expect((await app.get(JournalService).verify(a.tenantId)).ok).toBe(true);
    });

    it('redémarrage du serveur : sessions, ventes et journal intacts', async () => {
      const token = postes[4]!.token;
      const sold = await call('POST', '/sales', sale([{ ...plenty, quantity: 1 }]), token);
      expect(sold.status).toBe(201);
      await app.close();
      const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
      app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
      app.setGlobalPrefix('api');
      await app.init();
      await app.getHttpAdapter().getInstance().ready();
      expect((await call('GET', '/auth/me', undefined, token)).status).toBe(200);
      expect((await call('GET', `/sales/${sold.body.id as string}`, undefined, owner)).status).toBe(
        200,
      );
      expect((await call('GET', '/cash/sessions/current', undefined, token)).status).toBe(200);
      expect((await app.get(JournalService).verify(a.tenantId)).ok).toBe(true);
    }, 60_000);
  });

  // --- Charge --------------------------------------------------------------------------------------

  describe('charge', () => {
    it(`${POSTES} postes vendent en parallèle : ni erreur, ni doublon, stock juste`, async () => {
      const before = await stockOf(plenty.id);
      const latencies: number[] = [];
      const results = await Promise.all(
        postes.map(async (p) => {
          const statuses: number[] = [];
          for (let i = 0; i < SALES_PER_POSTE; i++) {
            const r = await call('POST', '/sales', sale([{ ...plenty, quantity: 1 }]), p.token);
            statuses.push(r.status);
            latencies.push(r.ms);
            if (r.status === 201) statuses.push(r.body.saleNo as number);
          }
          return statuses;
        }),
      );
      const total = POSTES * SALES_PER_POSTE;
      const codes = results.flatMap((s) => s.filter((_, i) => i % 2 === 0));
      expect(codes.filter((c) => c !== 201)).toEqual([]);
      const saleNos = results.flatMap((s) => s.filter((_, i) => i % 2 === 1));
      expect(new Set(saleNos).size).toBe(total);
      expect(await stockOf(plenty.id)).toBe(before - total);
      expect((await app.get(JournalService).verify(a.tenantId)).ok).toBe(true);
      console.info(
        `Charge : ${total} ventes, ${POSTES} postes — médiane ${percentile(latencies, 50).toFixed(0)} ms, p95 ${percentile(latencies, 95).toFixed(0)} ms`,
      );
      expect(percentile(latencies, 95)).toBeLessThan(5_000);
    }, 180_000);

    it(`recherche et scan en moins d’une seconde sur ${CATALOG_SIZE} produits`, async () => {
      await asApp(a.tenantId, async (c) => {
        await c.query(
          `INSERT INTO products (tenant_id, name, sale_price_xof, created_by, updated_by)
           SELECT $1, 'Produit de charge ' || g, 100 + g, $2, $2 FROM generate_series(1, $3) g`,
          [a.tenantId, a.owner.id, CATALOG_SIZE],
        );
        await c.query(
          `INSERT INTO product_barcodes (tenant_id, product_id, code, created_by)
           SELECT $1, p.id, 'CHG' || substr(p.name, 19), $2 FROM products p
           WHERE p.name LIKE 'Produit de charge %'`,
          [a.tenantId, a.owner.id],
        );
      });
      const cashier = postes[5]!.token;
      const search: number[] = [];
      const scan: number[] = [];
      for (let i = 0; i < 10; i++) {
        const n = 1 + Math.floor(Math.random() * CATALOG_SIZE);
        const s = await call('GET', `/catalog/products?q=charge ${n}&limit=20`, undefined, cashier);
        expect(s.status).toBe(200);
        expect(
          (s.body as unknown as { name: string }[]).some(
            (p) => p.name === `Produit de charge ${n}`,
          ),
        ).toBe(true);
        search.push(s.ms);
        const b2 = await call('GET', `/catalog/barcodes/CHG${n}`, undefined, cashier);
        expect(b2.status).toBe(200);
        scan.push(b2.ms);
      }
      console.info(
        `Catalogue ${CATALOG_SIZE} produits — recherche médiane ${percentile(search, 50).toFixed(0)} ms, scan médian ${percentile(scan, 50).toFixed(0)} ms`,
      );
      expect(percentile(search, 50)).toBeLessThan(1_000);
      expect(percentile(scan, 50)).toBeLessThan(1_000);
    }, 120_000);
  });
});
