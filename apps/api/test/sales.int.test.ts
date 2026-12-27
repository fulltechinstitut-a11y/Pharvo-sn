/**
 * Tests d'intégration de la vente au comptoir (S6a) : API HTTP complète contre PostgreSQL.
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
import { JournalService } from '../src/journal/journal.service';
import { acceptGivenPasswords } from './helpers';

const hasDb = Boolean(process.env.DATABASE_URL);

type Body = Record<string, unknown> & { code?: string; message?: string };
interface Res {
  status: number;
  body: Body & Body[];
}

interface Sale {
  id: string;
  saleNo: number;
  totalXof: number;
  changeXof: number;
  createdById: string;
  prescriptionValidatedByName: string | null;
  lines: {
    productName: string;
    quantity: number;
    lots: { lotNumber: string; quantity: number }[];
  }[];
  payments: { method: string; amountXof: number; reference: string | null }[];
}

function day(days: number): string {
  const d = new Date(`${dakarToday()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

describe.skipIf(!hasDb)('vente au comptoir (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let a: BootstrapResult;
  let owner: string;
  let cashier: string;
  let pharmacist: string;
  let paracetamol: { id: string };
  let antibiotic: { id: string };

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

  const usable = async (id: string) =>
    (
      (await call('GET', `/catalog/products/${id}`, undefined, owner)).body as unknown as {
        stock: { usable: number };
      }
    ).stock.usable;

  const sale = (
    lines: Record<string, unknown>[],
    payments: Record<string, unknown>[],
    extra = {},
  ) => ({
    clientSaleId: randomUUID(),
    lines,
    payments,
    ...extra,
  });

  beforeAll(async () => {
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    await app.init();
    acceptGivenPasswords(app);
    await app.getHttpAdapter().getInstance().ready();
    a = await app.get(BootstrapService).bootstrap({
      pharmacyName: 'Pharmacie du Fleuve (test S6a)',
      ownerFullName: 'Aminata Diop',
      ownerLogin: 'aminata.diop',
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
    cashier = await employee('moussa.ba', 'Moussa Ba', 'cashier', '4826');
    pharmacist = await employee('awa.ndiaye', 'Awa Ndiaye', 'pharmacist', '7391');

    // Vente sur session de caisse ouverte (ADR-0011) : une caisse par vendeur.
    const caisse2 = await call('POST', '/cash/drawers', { name: 'Caisse 2' }, owner);
    expect(caisse2.status).toBe(201);
    const drawers = (await call('GET', '/cash/drawers', undefined, owner)).body as unknown as {
      id: string;
      name: string;
    }[];
    for (const [token, name] of [
      [cashier, 'Caisse 1'],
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

    const mk = async (name: string, price: number, prescriptionRequired: boolean) => {
      const r = await call(
        'POST',
        '/catalog/products',
        { name, salePriceXof: price, regulatory: { prescriptionRequired } },
        owner,
      );
      expect(r.status).toBe(201);
      return r.body as unknown as { id: string };
    };
    paracetamol = await mk('Paracétamol 500 mg', 600, false);
    antibiotic = await mk('Amoxicilline 1 g', 2500, true);
    const lot = async (productId: string, lotNumber: string, expiresOn: string, qty: number) =>
      expect(
        (
          await call(
            'POST',
            '/stock/lots',
            { productId, lotNumber, expiresOn, openingQuantity: qty },
            owner,
          )
        ).status,
      ).toBe(201);
    await lot(paracetamol.id, 'PARA-LOIN', day(400), 10);
    await lot(paracetamol.id, 'PARA-PROCHE', day(30), 3);
    await lot(antibiotic.id, 'AMX-1', day(200), 5);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
  });

  it('enregistre une vente payée en deux moyens : premier périmé, premier sorti, monnaie rendue', async () => {
    const r = await call(
      'POST',
      '/sales',
      sale(
        [{ productId: paracetamol.id, quantity: 5, unitPriceXof: 600 }],
        [
          { method: 'cash', amountXof: 1000 },
          { method: 'wave', amountXof: 2000, reference: 'WV-778' },
        ],
        { cashTenderedXof: 2000 },
      ),
      cashier,
    );
    expect(r.status).toBe(201);
    const s = r.body as unknown as Sale;
    expect(s.saleNo).toBe(1);
    expect(s.totalXof).toBe(3000);
    expect(s.changeXof).toBe(1000);
    expect(s.lines[0]!.lots).toEqual([
      expect.objectContaining({ lotNumber: 'PARA-PROCHE', quantity: 3 }),
      expect.objectContaining({ lotNumber: 'PARA-LOIN', quantity: 2 }),
    ]);
    expect(await usable(paracetamol.id)).toBe(8);
    const ops = await app.get(JournalService).listByTypePrefixes(a.tenantId, ['sale.'], 10);
    const op = ops.find((o) => o.id === s.id);
    expect((await app.get(JournalService).verify(a.tenantId)).ok).toBe(true);
    expect(op?.type).toBe('sale.create');
    expect(op?.amountXof).toBe(3000);
  });

  it("ne compte qu'une fois une vente renvoyée par le poste", async () => {
    const body = sale(
      [{ productId: paracetamol.id, quantity: 1, unitPriceXof: 600 }],
      [{ method: 'card', amountXof: 600 }],
    );
    const first = await call('POST', '/sales', body, cashier);
    const again = await call('POST', '/sales', body, cashier);
    expect(first.status).toBe(201);
    expect(again.status).toBe(201);
    expect(again.body.id).toBe(first.body.id);
    expect(await usable(paracetamol.id)).toBe(7);
  });

  it('refuse un paiement incomplet, un prix périmé ou un stock insuffisant sans rien enregistrer', async () => {
    const line = { productId: paracetamol.id, quantity: 1, unitPriceXof: 600 };
    const short = await call(
      'POST',
      '/sales',
      sale([line], [{ method: 'cash', amountXof: 500 }]),
      cashier,
    );
    expect(short.status).toBe(400);
    const noRef = await call(
      'POST',
      '/sales',
      sale([line], [{ method: 'orange_money', amountXof: 600 }]),
      cashier,
    );
    expect(noRef.status).toBe(400);
    const price = await call(
      'POST',
      '/sales',
      sale([{ ...line, unitPriceXof: 500 }], [{ method: 'cash', amountXof: 500 }]),
      cashier,
    );
    expect(price.status).toBe(409);
    const stock = await call(
      'POST',
      '/sales',
      sale([{ ...line, quantity: 50 }], [{ method: 'cash', amountXof: 30_000 }]),
      cashier,
    );
    expect(stock.status).toBe(409);
    expect(await usable(paracetamol.id)).toBe(7);
  });

  it('exige la validation d’un pharmacien pour un médicament sur ordonnance', async () => {
    const line = { productId: antibiotic.id, quantity: 1, unitPriceXof: 2500 };
    const pay = [{ method: 'cash', amountXof: 2500 }];
    const alone = await call('POST', '/sales', sale([line], pay), cashier);
    expect(alone.status).toBe(403);
    expect(alone.body.code).toBe('approval_required');

    const wrong = await call(
      'POST',
      '/sales',
      sale([line], pay, {
        prescription: { reference: 'ORD-12', approver: { login: 'awa.ndiaye', secret: '0000' } },
      }),
      cashier,
    );
    expect(wrong.status).toBe(403);

    const unqualified = await call(
      'POST',
      '/sales',
      sale([line], pay, { prescription: { approver: { login: 'moussa.ba', secret: '4826' } } }),
      cashier,
    );
    expect(unqualified.status).toBe(403);
    expect(await usable(antibiotic.id)).toBe(5);

    const ok = await call(
      'POST',
      '/sales',
      sale([line], pay, {
        prescription: { reference: 'ORD-12', approver: { login: 'awa.ndiaye', secret: '7391' } },
      }),
      cashier,
    );
    expect(ok.status).toBe(201);
    expect((ok.body as unknown as Sale).prescriptionValidatedByName).toBe('Awa Ndiaye');

    // Le pharmacien habilité valide lui-même sa propre vente.
    const self = await call('POST', '/sales', sale([line], pay), pharmacist);
    expect(self.status).toBe(201);
    expect(await usable(antibiotic.id)).toBe(3);
  });

  it('le caissier ne voit que ses ventes ; un compte sans droit de vente est refusé', async () => {
    const mine = (await call('GET', '/sales', undefined, cashier)).body as unknown as Sale[];
    expect(mine.length).toBeGreaterThan(0);
    const all = (await call('GET', '/sales', undefined, owner)).body as unknown as Sale[];
    expect(all.length).toBeGreaterThan(mine.length);
    expect(new Set(mine.map((s) => s.createdById)).size).toBe(1);
    const receiver = await employee('cheikh.sy', 'Cheikh Sy', 'receiver', '5172');
    const denied = await call(
      'POST',
      '/sales',
      sale(
        [{ productId: paracetamol.id, quantity: 1, unitPriceXof: 600 }],
        [{ method: 'cash', amountXof: 600 }],
      ),
      receiver,
    );
    expect(denied.status).toBe(403);
  });
});
