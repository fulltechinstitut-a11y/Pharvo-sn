/**
 * Tests d'intégration du catalogue et du stock (S4) : API HTTP complète contre PostgreSQL.
 * Ignorés si DATABASE_URL n'est pas défini ; toujours exécutés en CI.
 */
import 'reflect-metadata';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { dakarToday } from '@pharvo/domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { DatabaseService } from '../src/database/database.service';
import { AccessLogService } from '../src/identity/access-log.service';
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

interface Product {
  id: string;
  name: string;
  salePriceXof: number;
  barcodes: string[];
  version: number;
  status: string;
  stock: {
    total: number;
    usable: number;
    expired: number;
    expiringSoon: number;
    nearestExpiry: string | null;
  };
  alerts: { lowStock: boolean; expiringSoon: boolean; expired: boolean };
  lots: { id: string; lotNumber: string; quantity: number; expiry: string; expiresOn: string }[];
}

/** Date décalée de `days` jours par rapport à aujourd'hui (Dakar). */
function day(days: number): string {
  const d = new Date(`${dakarToday()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

describe.skipIf(!hasDb)('catalogue et stock (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;
  let journal: JournalService;
  let accessLog: AccessLogService;
  let a: BootstrapResult;
  let owner: string;
  let receiver: { id: string; token: string };
  let seller: { id: string; token: string };
  let product: Product;
  let lotA: string; // périme bientôt
  let lotB: string; // périme plus tard
  let ownerMfaSecret: string;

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

  async function employee(login: string, fullName: string, templateKey: string) {
    const password = 'Equipe2026x';
    const created = await call('POST', '/users', { fullName, login, password }, owner);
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
    return { id: created.body.id as string, token: r.body.token as string };
  }

  const getProduct = async (id = product.id) =>
    (await call('GET', `/catalog/products/${id}`, undefined, owner)).body as unknown as Product;

  beforeAll(async () => {
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    await app.init();
    acceptGivenPasswords(app);
    await app.getHttpAdapter().getInstance().ready();
    db = app.get(DatabaseService);
    journal = app.get(JournalService);
    accessLog = app.get(AccessLogService);
    a = await app.get(BootstrapService).bootstrap({
      pharmacyName: 'Pharmacie du Pont Faidherbe (test S4)',
      ownerFullName: 'Aminata Ndiaye',
      ownerLogin: 'aminata.ndiaye',
    });
    const login = await call('POST', '/auth/login', {
      deviceId: a.device.id,
      deviceSecret: a.device.secret,
      login: a.owner.login,
      password: a.owner.temporaryPassword,
    });
    owner = login.body.token as string;
    ownerMfaSecret = (await call('POST', '/auth/mfa/setup', undefined, owner)).body
      .secret as string;
    offset += 30_000;
    await call(
      'POST',
      '/auth/mfa/activate',
      { code: currentTotp(ownerMfaSecret, Date.now()) },
      owner,
    );
    receiver = await employee('ousmane.ba', 'Ousmane Ba', 'receiver');
    seller = await employee('khady.fall', 'Khady Fall', 'seller');
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
  });

  describe('catalogue', () => {
    it('crée une famille et un produit avec ses codes-barres', async () => {
      const fam = await call('POST', '/catalog/families', { name: 'Antalgiques' }, owner);
      expect(fam.status).toBe(201);
      const created = await call(
        'POST',
        '/catalog/products',
        {
          name: 'Paracétamol 500 mg',
          presentation: 'Boîte de 16 comprimés',
          familyId: fam.body.id,
          salePriceXof: 1250,
          minStock: 10,
          barcodes: ['4006381333931', 'INT-0001'],
          regulatory: { prescriptionRequired: false, list: null, notes: null },
        },
        owner,
      );
      expect(created.status).toBe(201);
      product = created.body as unknown as Product;
      expect(product.barcodes).toEqual(['4006381333931', 'INT-0001']);
      expect(product.stock.total).toBe(0);
      expect(product.alerts.lowStock).toBe(true);
    });

    it('refuse un code-barres déjà attribué et un prix non entier', async () => {
      const dup = await call(
        'POST',
        '/catalog/products',
        { name: 'Autre produit', salePriceXof: 500, barcodes: ['INT-0001'] },
        owner,
      );
      expect(dup.status).toBe(409);
      const bad = await call(
        'POST',
        '/catalog/products',
        { name: 'Prix décimal', salePriceXof: 99.5 },
        owner,
      );
      expect(bad.status).toBe(400);
    });

    it('retrouve un produit par son nom ou son code-barres', async () => {
      const byName = await call('GET', '/catalog/products?q=parac', undefined, owner);
      expect((byName.body as unknown as Product[]).map((p) => p.id)).toEqual([product.id]);
      const byCode = await call('GET', '/catalog/barcodes/INT-0001', undefined, owner);
      expect(byCode.body.id).toBe(product.id);
      expect((await call('GET', '/catalog/barcodes/INCONNU', undefined, owner)).status).toBe(404);
    });

    it('un vendeur consulte le catalogue mais ne peut pas le modifier (refus journalisé)', async () => {
      expect((await call('GET', '/catalog/products', undefined, seller.token)).status).toBe(200);
      const r = await call(
        'POST',
        '/catalog/products',
        { name: 'Tentative', salePriceXof: 1 },
        seller.token,
      );
      expect(r.status).toBe(403);
      const log = await accessLog.list(a.tenantId, 20);
      expect(log.some((e) => e.event === 'access.denied' && e.userId === seller.id)).toBe(true);
    });

    it('historise une modification avec avant / après et motif', async () => {
      const current = await getProduct();
      const r = await call(
        'POST',
        `/catalog/products/${product.id}`,
        {
          product: {
            name: current.name,
            presentation: 'Boîte de 16 comprimés sécables',
            familyId: null,
            salePriceXof: 1300,
            minStock: 10,
            barcodes: ['4006381333931'],
          },
          reason: 'Nouveau tarif grossiste',
        },
        owner,
      );
      expect(r.status).toBe(200);
      expect(r.body.salePriceXof).toBe(1300);
      expect(r.body.barcodes).toEqual(['4006381333931']);
      expect(r.body.version).toBe(2);
      const ops = await journal.listByTypePrefixes(a.tenantId, ['catalog.'], 10);
      const change = ops.find((o) => o.type === 'catalog.price_changed')!;
      expect(change.reason).toBe('Nouveau tarif grossiste');
      expect((change.payload.before as { salePriceXof: number }).salePriceXof).toBe(1250);
      expect((change.payload.after as { salePriceXof: number }).salePriceXof).toBe(1300);
      // Le code retiré est libre pour un autre produit.
      expect((await call('GET', '/catalog/barcodes/INT-0001', undefined, owner)).status).toBe(404);
    });

    it('le changement de prix exige la permission dédiée', async () => {
      const current = await getProduct();
      const body = {
        product: {
          name: current.name,
          presentation: null,
          familyId: null,
          salePriceXof: 1,
          minStock: 10,
          barcodes: current.barcodes,
        },
        reason: 'Tentative de baisse',
      };
      // Le réceptionnaire n'a pas stock:configure : refus avant même de regarder le prix.
      expect(
        (await call('POST', `/catalog/products/${product.id}`, body, receiver.token)).status,
      ).toBe(403);
      expect((await getProduct()).salePriceXof).toBe(1300);
    });
  });

  describe('lots et mouvements', () => {
    it('crée des lots avec reprise du stock initial', async () => {
      const r1 = await call(
        'POST',
        '/stock/lots',
        {
          productId: product.id,
          lotNumber: 'A123',
          expiresOn: day(30),
          purchasePriceXof: 900,
          supplierName: 'Laborex',
          openingQuantity: 12,
        },
        receiver.token,
      );
      expect(r1.status).toBe(201);
      lotA = r1.body.lotId as string;
      const r2 = await call(
        'POST',
        '/stock/lots',
        { productId: product.id, lotNumber: 'B456', expiresOn: day(400), openingQuantity: 20 },
        receiver.token,
      );
      lotB = r2.body.lotId as string;
      const p = await getProduct();
      expect(p.stock).toMatchObject({ total: 32, usable: 32, expired: 0, expiringSoon: 12 });
      expect(p.alerts).toMatchObject({ lowStock: false, expiringSoon: true, expired: false });
      // Les dates de péremption reviennent telles que saisies, quel que soit le fuseau du serveur.
      expect(p.lots.map((l) => [l.lotNumber, l.quantity, l.expiry, l.expiresOn])).toEqual([
        ['A123', 12, 'soon', day(30)],
        ['B456', 20, 'ok', day(400)],
      ]);
      expect(p.stock.nearestExpiry).toBe(day(30));
      const dup = await call(
        'POST',
        '/stock/lots',
        { productId: product.id, lotNumber: 'A123', expiresOn: day(30) },
        receiver.token,
      );
      expect(dup.status).toBe(409);
    });

    it('enregistre une casse motivée et refuse une sortie supérieure au stock', async () => {
      const noReason = await call(
        'POST',
        '/stock/movements',
        { type: 'breakage', lines: [{ lotId: lotA, quantity: -2 }] },
        receiver.token,
      );
      expect(noReason.status).toBe(400);
      const wrongSign = await call(
        'POST',
        '/stock/movements',
        { type: 'breakage', reason: 'Flacon brisé', lines: [{ lotId: lotA, quantity: 2 }] },
        receiver.token,
      );
      expect(wrongSign.status).toBe(400);
      const ok = await call(
        'POST',
        '/stock/movements',
        { type: 'breakage', reason: 'Boîtes écrasées', lines: [{ lotId: lotA, quantity: -2 }] },
        receiver.token,
      );
      expect(ok.status).toBe(201);
      expect((ok.body.movements as { balanceAfter: number }[])[0]!.balanceAfter).toBe(10);
      const tooMuch = await call(
        'POST',
        '/stock/movements',
        { type: 'breakage', reason: 'Inondation', lines: [{ lotId: lotA, quantity: -11 }] },
        receiver.token,
      );
      expect(tooMuch.status).toBe(409);
      expect((await getProduct()).stock.total).toBe(30);
    });

    it('sans « Stock — Valider », la régularisation attend une validation', async () => {
      const body = {
        type: 'adjustment',
        reason: 'Recomptage après erreur de saisie',
        lines: [{ lotId: lotB, quantity: -1 }],
      };
      const asked = await call('POST', '/stock/movements', body, receiver.token);
      expect(asked.status).toBe(201);
      expect(asked.body).toMatchObject({ pending: true, amountXof: 1300 });
      expect((await getProduct()).stock.total).toBe(30);
      expect((await call('POST', '/stock/movements', body, owner)).status).toBe(201);
      expect((await getProduct()).stock.total).toBe(29);
    });

    it('ne propose aucun moyen de saisir un solde ni un mouvement automatique', async () => {
      const sale = await call(
        'POST',
        '/stock/movements',
        { type: 'sale', lines: [{ lotId: lotB, quantity: -1 }] },
        owner,
      );
      expect(sale.status).toBe(400);
      const setBalance = await call('POST', '/stock/lots/' + lotB, { quantity: 1000 }, owner);
      expect(setBalance.status).toBe(404);
    });

    it('la base refuse toute modification directe des mouvements et des lots', async () => {
      await expect(
        db.withTenant(a.tenantId, (c) =>
          c.query(`UPDATE stock_movements SET quantity = 999 WHERE lot_id = $1`, [lotB]),
        ),
      ).rejects.toThrow();
      await expect(
        db.withTenant(a.tenantId, (c) => c.query(`DELETE FROM lots WHERE id = $1`, [lotB])),
      ).rejects.toThrow();
      await expect(
        db.withTenant(a.tenantId, (c) =>
          c.query(
            `INSERT INTO stock_movements (tenant_id, operation_id, lot_id, product_id, type,
               quantity, created_by)
             SELECT tenant_id, operation_id, lot_id, product_id, 'adjustment', -1000, created_by
             FROM stock_movements WHERE lot_id = $1 LIMIT 1`,
            [lotB],
          ),
        ),
      ).rejects.toThrow(/Stock insuffisant/);
    });

    it('bloque toute entrée sur un lot périmé et n’en autorise que le retrait', async () => {
      // Lot repris en stock, puis arrivé à péremption (date vieillie directement en base).
      const r = await call(
        'POST',
        '/stock/lots',
        { productId: product.id, lotNumber: 'OLD1', expiresOn: day(1), openingQuantity: 5 },
        receiver.token,
      );
      const oldLot = r.body.lotId as string;
      await db.withPlatform(async (c) => {
        await c.query(`SET LOCAL session_replication_role = replica`);
        await c.query(`UPDATE lots SET expires_on = $2 WHERE id = $1`, [oldLot, day(-2)]);
      });
      const p = await getProduct();
      expect(p.alerts.expired).toBe(true);
      expect(p.stock.expired).toBe(5);
      const breakage = await call(
        'POST',
        '/stock/movements',
        { type: 'breakage', reason: 'Test', lines: [{ lotId: oldLot, quantity: -1 }] },
        receiver.token,
      );
      expect(breakage.status).toBe(201);
      const add = await call(
        'POST',
        '/stock/movements',
        { type: 'adjustment', reason: 'Ajout interdit', lines: [{ lotId: oldLot, quantity: 1 }] },
        owner,
      );
      expect(add.status).toBe(400);
      const out = await call(
        'POST',
        '/stock/movements',
        {
          type: 'expiry',
          reason: 'Retrait du lot périmé',
          lines: [{ lotId: oldLot, quantity: -4 }],
        },
        receiver.token,
      );
      expect(out.status).toBe(201);
      const after = await getProduct();
      expect(after.stock.expired).toBe(0);
      const overview = await call('GET', '/stock/overview', undefined, owner);
      expect(overview.body.expiredLots).toBe(0);
    });

    it('retrace l’historique complet du produit (F-08) et garde le journal intègre', async () => {
      const r = await call('GET', `/catalog/products/${product.id}/history`, undefined, owner);
      expect(r.status).toBe(200);
      const types = (r.body as unknown as { type: string }[]).map((e) => e.type);
      expect(types).toEqual(
        expect.arrayContaining([
          'catalog.product_created',
          'catalog.price_changed',
          'stock.lot_created',
          'stock.movement',
        ]),
      );
      const moves = await call('GET', `/stock/movements?productId=${product.id}`, undefined, owner);
      expect((moves.body as unknown as { type: string }[]).map((m) => m.type)).toEqual(
        expect.arrayContaining(['opening', 'breakage', 'adjustment', 'expiry']),
      );
      expect((await journal.verify(a.tenantId)).ok).toBe(true);
    });

    it('isole le catalogue de chaque officine', async () => {
      const other = await app.get(BootstrapService).bootstrap({
        pharmacyName: 'Autre officine (test S4)',
        ownerFullName: 'Moussa Diallo',
        ownerLogin: 'moussa.diallo',
      });
      const seen = await db.withTenant(other.tenantId, (c) =>
        c.query(`SELECT count(*)::int AS n FROM lot_balances`),
      );
      expect(seen.rows[0].n).toBe(0);
    });
  });
});
