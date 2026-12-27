/**
 * Sauvegarde et restauration d'une officine (S12, 3e lot ; ADR-0030) : une officine en activité
 * est exportée, chiffrée, effacée, puis restaurée ; tout doit revenir à l'identique (lignes,
 * journal chaîné, stock, ventes) sans toucher à l'autre officine. Ignorés si DATABASE_URL n'est
 * pas défini ; toujours exécutés en CI.
 */
import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { dakarToday } from '@pharvo/domain';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import {
  decryptDump,
  encryptDump,
  eraseTenantWith,
  exportTenant,
  restoreTenant,
  summarize,
  type TenantDump,
} from '../src/backup/tenant-backup';
import { pgConfigFromEnv } from '../src/database/pg-config';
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

/** Contenu comparable d'une sauvegarde : lignes triées, sans la date d'export. */
const fingerprint = (d: TenantDump) =>
  Object.fromEntries(
    Object.entries(d.tables).map(([t, rows]) => [t, rows.map((r) => JSON.stringify(r)).sort()]),
  );

describe.skipIf(!hasDb)('sauvegarde et restauration d’une officine (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let a: BootstrapResult;
  let b: BootstrapResult;
  let owner: string;
  let ownerB: string;
  let cashier: string;
  let pg: Client;
  let product = '';
  let saleId = '';
  let dump: TenantDump;
  let otherBefore: TenantDump;
  const key = randomBytes(32);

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

  async function ownerLogin(r: BootstrapResult) {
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

  const cashierLogin = async () =>
    (
      await call('POST', '/auth/login', {
        deviceId: a.device.id,
        deviceSecret: a.device.secret,
        login: 'binta.sall',
        password: 'Equipe2026x',
      })
    ).body.token as string;

  const total = async () =>
    (
      (await call('GET', `/catalog/products/${product}`, undefined, owner)).body as unknown as {
        stock: { total: number };
      }
    ).stock.total;

  const transaction = async (fn: () => Promise<unknown>) => {
    await pg.query('BEGIN');
    try {
      await fn();
      await pg.query('COMMIT');
    } catch (err) {
      await pg.query('ROLLBACK');
      throw err;
    }
  };

  beforeAll(async () => {
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    await app.init();
    acceptGivenPasswords(app);
    await app.getHttpAdapter().getInstance().ready();
    pg = new Client(pgConfigFromEnv()!);
    await pg.connect();

    a = await app.get(BootstrapService).bootstrap({
      pharmacyName: 'Pharmacie de Rufisque (test sauvegarde)',
      ownerFullName: 'Coumba Ndiaye',
      ownerLogin: 'coumba.ndiaye',
    });
    b = await app.get(BootstrapService).bootstrap({
      pharmacyName: 'Pharmacie de Thiès (test sauvegarde)',
      ownerFullName: 'Pape Sy',
      ownerLogin: 'pape.sy',
    });
    owner = await ownerLogin(a);
    ownerB = await ownerLogin(b);

    // Une officine en activité : équipe, catalogue, lots, caisse, ventes, régularisation.
    const roles = (await call('GET', '/roles', undefined, owner)).body as unknown as {
      id: string;
      templateKey: string | null;
    }[];
    const created = await call(
      'POST',
      '/users',
      { fullName: 'Binta Sall', login: 'binta.sall', password: 'Equipe2026x', pin: '4826' },
      owner,
    );
    await call(
      'POST',
      `/roles/${roles.find((r) => r.templateKey === 'cashier')!.id}/assign`,
      { userId: created.body.id },
      owner,
    );
    cashier = await cashierLogin();
    const p = await call(
      'POST',
      '/catalog/products',
      {
        name: 'Sirop sauvegarde',
        salePriceXof: 1_500,
        location: 'Rayon B',
        barcodes: ['SAV-0001'],
      },
      owner,
    );
    expect(p.status).toBe(201);
    product = p.body.id as string;
    const d = new Date(`${dakarToday()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 300);
    expect(
      (
        await call(
          'POST',
          '/stock/lots',
          {
            productId: product,
            lotNumber: 'SAV-1',
            expiresOn: d.toISOString().slice(0, 10),
            openingQuantity: 50,
          },
          owner,
        )
      ).status,
    ).toBe(201);
    const drawers = (await call('GET', '/cash/drawers', undefined, owner)).body as unknown as {
      id: string;
    }[];
    expect(
      (
        await call(
          'POST',
          '/cash/sessions',
          { clientSessionId: randomUUID(), drawerId: drawers[0]!.id, floatXof: 10_000 },
          cashier,
        )
      ).status,
    ).toBe(201);
    for (let i = 0; i < 5; i++) {
      const s = await call(
        'POST',
        '/sales',
        {
          clientSaleId: randomUUID(),
          lines: [{ productId: product, quantity: 2, unitPriceXof: 1_500 }],
          payments: [
            {
              method: i % 2 ? 'wave' : 'cash',
              amountXof: 3_000,
              reference: i % 2 ? `WV-${i}` : null,
            },
          ],
        },
        cashier,
      );
      expect(s.status).toBe(201);
      saleId = s.body.id as string;
    }
    const lot = (
      (await call('GET', `/catalog/products/${product}`, undefined, owner)).body as unknown as {
        lots: { id: string }[];
      }
    ).lots[0]!.id;
    expect(
      (
        await call(
          'POST',
          '/stock/movements',
          { type: 'breakage', reason: 'Flacon cassé', lines: [{ lotId: lot, quantity: -1 }] },
          owner,
        )
      ).status,
    ).toBe(201);
    expect(await total()).toBe(39);
  }, 120_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    await pg?.end();
    await app?.close();
  });

  it('exporte toute l’officine, chiffrée ; le fichier altéré ou la mauvaise clé sont refusés', async () => {
    otherBefore = await exportTenant(pg, b.tenantId);
    const t0 = performance.now();
    const raw = await exportTenant(pg, a.tenantId);
    const file = encryptDump(raw, key);
    dump = decryptDump(file, key);
    console.info(
      `Sauvegarde : ${summarize(dump).rows} lignes, ${(file.length / 1024).toFixed(0)} Ko en ${(performance.now() - t0).toFixed(0)} ms`,
    );
    expect(dump.tenantId).toBe(a.tenantId);
    expect(dump.tables.sales).toHaveLength(5);
    expect(dump.tables.operations!.length).toBeGreaterThan(10);
    expect(dump.tables).not.toHaveProperty('auth_sessions');
    // Aucune ligne d'une autre officine.
    for (const rows of Object.values(dump.tables)) {
      for (const r of rows as { tenant_id?: string; id?: string }[]) {
        expect(r.tenant_id ?? r.id).toBe(a.tenantId);
      }
    }
    expect(file.includes(Buffer.from('Sirop sauvegarde'))).toBe(false);
    const tampered = Buffer.from(file);
    tampered.writeUInt8(tampered.readUInt8(tampered.length - 1) ^ 1, tampered.length - 1);
    expect(() => decryptDump(tampered, key)).toThrow('altéré');
    expect(() => decryptDump(file, randomBytes(32))).toThrow('mauvaise clé');
  });

  it('refuse une restauration sur une officine existante ou sur un autre schéma', async () => {
    await expect(restoreTenant(pg, dump)).rejects.toThrow('existe déjà');
    await expect(
      restoreTenant(
        pg,
        { ...dump, migrations: [...dump.migrations, '9999_futur.sql'] },
        { replace: true },
      ),
    ).rejects.toThrow('Schéma différent');
    // Rien n'a bougé.
    expect(await total()).toBe(39);
  });

  it('après la perte de l’officine, la restaure à l’identique en quelques secondes', async () => {
    await transaction(() => eraseTenantWith(pg, a.tenantId));
    expect((await call('GET', '/auth/me', undefined, owner)).status).toBe(401);
    expect((await exportTenant(pg, b.tenantId).catch(() => null))?.tenantId).toBe(b.tenantId);

    const t0 = performance.now();
    const restored = await restoreTenant(pg, dump);
    const seconds = (performance.now() - t0) / 1000;
    console.info(`Restauration : ${restored.rows} lignes en ${seconds.toFixed(2)} s`);
    expect(seconds).toBeLessThan(4 * 3600);

    const again = await exportTenant(pg, a.tenantId);
    expect(fingerprint(again)).toEqual(fingerprint(dump));
    const chain = await app.get(JournalService).verify(a.tenantId);
    expect(chain).toMatchObject({ ok: true, count: dump.tables.operations!.length });

    // Les sessions ne sont pas restaurées : chacun se reconnecte, et tout est là.
    expect((await call('GET', '/auth/me', undefined, cashier)).status).toBe(401);
    owner = await (async () =>
      (
        await call('POST', '/auth/login', {
          deviceId: a.device.id,
          deviceSecret: a.device.secret,
          login: a.owner.login,
          password: a.owner.temporaryPassword,
        })
      ).body.token as string)();
    const mfa = await call('GET', '/auth/me', undefined, owner);
    expect(mfa.status).toBeLessThan(500);
    cashier = await cashierLogin();
    expect(cashier).toBeTruthy();
    const sale = await call('GET', `/sales/${saleId}`, undefined, cashier);
    expect(sale.status).toBe(200);
    expect(sale.body.totalXof).toBe(3_000);
  });

  it('l’autre officine n’a pas été touchée ; la restauration peut remplacer l’existante', async () => {
    expect(fingerprint(await exportTenant(pg, b.tenantId))).toEqual(fingerprint(otherBefore));
    expect((await call('GET', '/auth/me', undefined, ownerB)).status).toBe(200);
    expect((await app.get(JournalService).verify(b.tenantId)).ok).toBe(true);

    await restoreTenant(pg, dump, { replace: true });
    expect(fingerprint(await exportTenant(pg, a.tenantId))).toEqual(fingerprint(dump));
    expect((await app.get(JournalService).verify(a.tenantId)).ok).toBe(true);
  });
});
