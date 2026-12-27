/**
 * Tests d'intégration des réceptions et retours fournisseurs (S5) : API HTTP complète contre
 * PostgreSQL. Ignorés si DATABASE_URL n'est pas défini ; toujours exécutés en CI.
 */
import 'reflect-metadata';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { dakarToday } from '@pharvo/domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { DatabaseService } from '../src/database/database.service';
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
  minStock: number;
  maxStock: number | null;
  stock: { total: number; usable: number };
  alerts: { lowStock: boolean; overStock: boolean };
  lots: {
    id: string;
    lotNumber: string;
    quantity: number;
    supplierName: string | null;
    receptionRef: string | null;
  }[];
}

interface Reception {
  id: string;
  status: string;
  version: number;
  ready: boolean;
  supplierName: string;
  acceptedValueXof: number | null;
  validationOperationId: string | null;
  totals: { accepted: number; shortage: number; damaged: number; linesWithGap: number };
  lines: {
    lineNo: number;
    lotId: string | null;
    problems: string[];
    gaps: { accepted: number; shortage: number; damaged: number };
  }[];
}

function day(days: number): string {
  const d = new Date(`${dakarToday()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

describe.skipIf(!hasDb)('réceptions et retours fournisseurs (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;
  let journal: JournalService;
  let a: BootstrapResult;
  let owner: string;
  let receiver: string;
  let supplierId: string;
  let productA: Product;
  let productB: Product;
  let first: Reception;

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
    return r.body.token as string;
  }

  const getProduct = async (id: string) =>
    (await call('GET', `/catalog/products/${id}`, undefined, owner)).body as unknown as Product;

  const draftBody = (deliveryRef: string, lines: Record<string, unknown>[]) => ({
    supplierId,
    deliveryRef,
    documentDate: dakarToday(),
    notes: null,
    lines,
  });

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
    a = await app.get(BootstrapService).bootstrap({
      pharmacyName: 'Pharmacie de Guet Ndar (test S5)',
      ownerFullName: 'Fatou Sarr',
      ownerLogin: 'fatou.sarr',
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
    receiver = await employee('ibrahima.gueye', 'Ibrahima Gueye', 'receiver');

    const mk = async (name: string, extra: Record<string, unknown>) => {
      const r = await call(
        'POST',
        '/catalog/products',
        { name, salePriceXof: 1000, ...extra },
        owner,
      );
      expect(r.status).toBe(201);
      return r.body as unknown as Product;
    };
    productA = await mk('Amoxicilline 500 mg', { minStock: 2, maxStock: 20 });
    productB = await mk('Sérum physiologique', { minStock: 0 });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
  });

  describe('fournisseurs', () => {
    it('réserve la fiche fournisseur au paramétrage, la consultation à tous les réceptionnaires', async () => {
      const denied = await call('POST', '/suppliers', { name: 'Laborex Sénégal' }, receiver);
      expect(denied.status).toBe(403);
      const created = await call(
        'POST',
        '/suppliers',
        { name: 'Laborex Sénégal', phone: '+221 33 800 00 00', email: '' },
        owner,
      );
      expect(created.status).toBe(201);
      expect(created.body.email).toBeNull();
      supplierId = created.body.id as string;
      const dup = await call('POST', '/suppliers', { name: 'laborex sénégal' }, owner);
      expect(dup.status).toBe(409);
      const list = await call('GET', '/suppliers', undefined, receiver);
      expect(list.status).toBe(200);
      expect((list.body as unknown as { id: string }[]).map((s) => s.id)).toContain(supplierId);
    });

    it('modifie un fournisseur avec motif', async () => {
      const r = await call(
        'POST',
        `/suppliers/${supplierId}`,
        {
          supplier: { name: 'Laborex Sénégal', phone: '+221 33 800 00 01' },
          reason: 'Nouveau numéro',
        },
        owner,
      );
      expect(r.status).toBe(200);
      expect(r.body.phone).toBe('+221 33 800 00 01');
      expect(r.body.version).toBe(2);
    });
  });

  describe('réception', () => {
    it('un réceptionnaire saisit un brouillon : écarts calculés, stock inchangé', async () => {
      const r = await call(
        'POST',
        '/receptions',
        draftBody('BL-2026-0001', [
          {
            productId: productA.id,
            expectedQty: 10,
            receivedQty: 8,
            damagedQty: 1,
            lotNumber: 'AMX-01',
            expiresOn: day(300),
            purchasePriceXof: 500,
          },
          { productId: productB.id, expectedQty: 5, receivedQty: 0 },
        ]),
        receiver,
      );
      expect(r.status).toBe(201);
      first = r.body as unknown as Reception;
      expect(first.status).toBe('draft');
      expect(first.ready).toBe(true);
      expect(first.totals).toMatchObject({ accepted: 7, shortage: 7, damaged: 1, linesWithGap: 2 });
      expect((await getProduct(productA.id)).stock.total).toBe(0);
    });

    it('signale les lignes incomplètes et refuse de les valider', async () => {
      const r = await call(
        'POST',
        `/receptions/${first.id}`,
        {
          version: first.version,
          reception: draftBody('BL-2026-0001', [
            {
              productId: productA.id,
              expectedQty: 10,
              receivedQty: 8,
              damagedQty: 1,
              lotNumber: 'AMX-01',
              expiresOn: day(300),
              purchasePriceXof: 500,
            },
            {
              productId: productB.id,
              expectedQty: 5,
              receivedQty: 5,
              lotNumber: 'SER-OLD',
              expiresOn: day(-1),
            },
          ]),
        },
        receiver,
      );
      expect(r.status).toBe(200);
      const draft = r.body as unknown as Reception;
      expect(draft.version).toBe(first.version + 1);
      expect(draft.ready).toBe(false);
      expect(draft.lines[1]!.problems).toContain(
        'Lot déjà périmé : il ne peut pas entrer en stock',
      );
      const refused = await call(
        'POST',
        `/receptions/${first.id}/validate`,
        { version: draft.version },
        owner,
      );
      expect(refused.status).toBe(400);
      expect(refused.body.message).toMatch(/Ligne 2/);
      first = draft;
    });

    it('refuse une modification sur une version dépassée', async () => {
      const r = await call(
        'POST',
        `/receptions/${first.id}`,
        { version: first.version - 1, reception: draftBody('BL-2026-0001', []) },
        receiver,
      );
      expect(r.status).toBe(409);
    });

    it('refuse un même bon de livraison saisi deux fois', async () => {
      const r = await call(
        'POST',
        '/receptions',
        draftBody('bl-2026-0001', [{ productId: productB.id, expectedQty: 1, receivedQty: 0 }]),
        receiver,
      );
      expect(r.status).toBe(409);
    });

    it('la validation est réservée aux personnes habilitées', async () => {
      const fixed = await call(
        'POST',
        `/receptions/${first.id}`,
        {
          version: first.version,
          reception: draftBody('BL-2026-0001', [
            {
              productId: productA.id,
              expectedQty: 10,
              receivedQty: 8,
              damagedQty: 1,
              lotNumber: 'AMX-01',
              expiresOn: day(300),
              purchasePriceXof: 500,
            },
            { productId: productB.id, expectedQty: 5, receivedQty: 0 },
          ]),
        },
        receiver,
      );
      expect(fixed.status).toBe(200);
      first = fixed.body as unknown as Reception;
      const denied = await call(
        'POST',
        `/receptions/${first.id}/validate`,
        { version: first.version },
        receiver,
      );
      expect(denied.status).toBe(403);
    });

    it('valide : crée le lot, enregistre l’entrée (reçu − abîmé) et fige la réception', async () => {
      const r = await call(
        'POST',
        `/receptions/${first.id}/validate`,
        { version: first.version },
        owner,
      );
      expect(r.status).toBe(200);
      const done = r.body as unknown as Reception;
      expect(done.status).toBe('validated');
      expect(done.acceptedValueXof).toBe(3500);
      expect(done.lines[0]!.lotId).toBeTruthy();
      expect(done.lines[1]!.lotId).toBeNull();

      const p = await getProduct(productA.id);
      expect(p.stock.usable).toBe(7);
      expect(p.lots[0]).toMatchObject({
        lotNumber: 'AMX-01',
        quantity: 7,
        supplierName: 'Laborex Sénégal',
        receptionRef: 'BL-2026-0001',
      });
      const moves = await call(
        'GET',
        `/stock/movements?productId=${productA.id}`,
        undefined,
        owner,
      );
      expect(moves.body).toEqual([
        expect.objectContaining({
          type: 'reception',
          quantity: 7,
          operationId: done.validationOperationId,
        }),
      ]);

      const again = await call(
        'POST',
        `/receptions/${first.id}/validate`,
        { version: done.version },
        owner,
      );
      expect(again.status).toBe(409);
      const edit = await call(
        'POST',
        `/receptions/${first.id}`,
        { version: done.version, reception: draftBody('BL-2026-0001', []) },
        owner,
      );
      expect(edit.status).toBe(409);
      first = done;
    });

    it('la base refuse toute modification d’une réception validée', async () => {
      await expect(
        db.withTenant(a.tenantId, (c) =>
          c.query(`UPDATE receptions SET delivery_ref = 'X' WHERE id = $1`, [first.id]),
        ),
      ).rejects.toThrow(/modification interdite/);
      await expect(
        db.withTenant(a.tenantId, (c) =>
          c.query(`DELETE FROM reception_lines WHERE reception_id = $1`, [first.id]),
        ),
      ).rejects.toThrow(/figées/);
    });

    it('une seconde livraison du même lot complète le lot existant', async () => {
      const r = await call(
        'POST',
        '/receptions',
        draftBody('BL-2026-0002', [
          {
            productId: productA.id,
            expectedQty: 3,
            receivedQty: 3,
            lotNumber: 'AMX-01',
            expiresOn: day(300),
            purchasePriceXof: 500,
          },
        ]),
        receiver,
      );
      expect(r.status).toBe(201);
      const v = await call(
        'POST',
        `/receptions/${r.body.id as string}/validate`,
        { version: r.body.version },
        owner,
      );
      expect(v.status).toBe(200);
      const p = await getProduct(productA.id);
      expect(p.lots).toHaveLength(1);
      expect(p.stock.usable).toBe(10);
    });

    it('annule un brouillon avec motif ; son numéro redevient libre', async () => {
      const r = await call(
        'POST',
        '/receptions',
        draftBody('BL-2026-0003', [{ productId: productB.id, expectedQty: 2, receivedQty: 0 }]),
        receiver,
      );
      const noReason = await call(
        'POST',
        `/receptions/${r.body.id as string}/cancel`,
        { version: r.body.version, reason: '' },
        receiver,
      );
      expect(noReason.status).toBe(400);
      const c = await call(
        'POST',
        `/receptions/${r.body.id as string}/cancel`,
        { version: r.body.version, reason: 'Saisi par erreur' },
        receiver,
      );
      expect(c.status).toBe(200);
      expect(c.body.status).toBe('cancelled');
      const reuse = await call(
        'POST',
        '/receptions',
        draftBody('BL-2026-0003', [{ productId: productB.id, expectedQty: 2, receivedQty: 0 }]),
        receiver,
      );
      expect(reuse.status).toBe(201);
      const archive = await call(
        'POST',
        `/suppliers/${supplierId}/archive`,
        { reason: 'Test' },
        owner,
      );
      expect(archive.status).toBe(409);
      await call(
        'POST',
        `/receptions/${reuse.body.id as string}/cancel`,
        { version: reuse.body.version, reason: 'Nettoyage du test' },
        receiver,
      );
    });

    it('liste les réceptions par statut', async () => {
      const r = await call('GET', '/receptions?status=validated', undefined, receiver);
      expect(r.status).toBe(200);
      expect((r.body as unknown as Reception[]).map((x) => x.status)).toEqual([
        'validated',
        'validated',
      ]);
    });
  });

  describe('retours fournisseurs et alertes', () => {
    it('un retour fournisseur sort la quantité du lot, avec motif, sans jamais passer sous zéro', async () => {
      const lotId = first.lines[0]!.lotId!;
      const denied = await call(
        'POST',
        '/supplier-returns',
        { supplierId, reason: 'Boîtes abîmées', lines: [{ lotId, quantity: 1 }] },
        receiver,
      );
      expect(denied.status).toBe(403);
      const tooMany = await call(
        'POST',
        '/supplier-returns',
        { supplierId, reason: 'Trop', lines: [{ lotId, quantity: 11 }] },
        owner,
      );
      expect(tooMany.status).toBe(409);
      const ok = await call(
        'POST',
        '/supplier-returns',
        {
          supplierId,
          returnRef: 'RET-01',
          reason: 'Boîtes abîmées',
          lines: [{ lotId, quantity: 4 }],
        },
        owner,
      );
      expect(ok.status).toBe(201);
      expect(ok.body.lines).toEqual([expect.objectContaining({ lotId, quantity: 4 })]);
      expect((await getProduct(productA.id)).stock.usable).toBe(6);
      const list = await call('GET', '/supplier-returns', undefined, receiver);
      expect((list.body as unknown as { reason: string }[])[0]!.reason).toBe('Boîtes abîmées');
    });

    it('signale le surstock au-delà du stock maximum (F-05)', async () => {
      const bad = await call(
        'POST',
        '/catalog/products',
        { name: 'Produit incohérent', salePriceXof: 100, minStock: 10, maxStock: 5 },
        owner,
      );
      expect(bad.status).toBe(400);
      const p = await getProduct(productA.id);
      const upd = await call(
        'POST',
        `/catalog/products/${productA.id}`,
        {
          product: { name: 'Amoxicilline 500 mg', salePriceXof: 1000, minStock: 2, maxStock: 5 },
          reason: 'Plafond de stock',
        },
        owner,
      );
      expect(upd.status).toBe(200);
      expect(p.alerts.overStock).toBe(false);
      expect((await getProduct(productA.id)).alerts.overStock).toBe(true);
      const over = await call('GET', '/catalog/products?alert=over', undefined, owner);
      expect((over.body as unknown as { id: string }[]).map((x) => x.id)).toEqual([productA.id]);
      const overview = await call('GET', '/stock/overview', undefined, owner);
      expect(overview.body.overStockProducts).toBe(1);
    });

    it('retrace la réception dans l’historique produit et garde le journal intègre', async () => {
      const h = await call('GET', `/catalog/products/${productA.id}/history`, undefined, owner);
      const types = (h.body as unknown as { type: string }[]).map((e) => e.type);
      expect(types).toEqual(
        expect.arrayContaining(['reception.validated', 'stock.supplier_return']),
      );
      expect((await journal.verify(a.tenantId)).ok).toBe(true);
    });

    it('isole les réceptions de chaque officine', async () => {
      const other = await app.get(BootstrapService).bootstrap({
        pharmacyName: 'Autre officine (test S5)',
        ownerFullName: 'Awa Diop',
        ownerLogin: 'awa.diop',
      });
      const seen = await db.withTenant(other.tenantId, (c) =>
        c.query(
          `SELECT (SELECT count(*) FROM receptions)::int AS r,
                  (SELECT count(*) FROM suppliers)::int AS s,
                  (SELECT count(*) FROM supplier_returns)::int AS x`,
        ),
      );
      expect(seen.rows[0]).toEqual({ r: 0, s: 0, x: 0 });
    });
  });
});
