/**
 * Tests d'intégration de l'inscription en ligne et de l'espace d'administration PHARVO
 * (ADR-0010). Ignorés si DATABASE_URL n'est pas défini ; toujours exécutés en CI.
 */
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { MailService, type Mail } from '../src/mail/mail.service';
import { DatabaseService } from '../src/database/database.service';
import { currentTotp } from '../src/identity/secrets';
import { PlatformAuthService } from '../src/platform/platform-auth.service';

const hasDb = Boolean(process.env.DATABASE_URL);

type Body = Record<string, unknown> & { code?: string; message?: string };
interface Res {
  status: number;
  body: Body & Body[];
}

const DAY = 86_400_000;

describe.skipIf(!hasDb)('inscription et administration PHARVO (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let admin: string;
  let mfaSecret: string;
  let tenantId: string;
  let device: { id: string; secret: string };
  const mails: Mail[] = [];
  const PASSWORD = 'Officine-2026';
  const email = `admin-${randomUUID().slice(0, 8)}@pharvo.test`;
  const suffix = randomUUID().slice(0, 6);

  const realNow = Date.now.bind(Date);
  let offset = 0;

  async function call(
    method: 'GET' | 'POST',
    url: string,
    body?: unknown,
    token?: string,
    ip = '10.0.0.1',
  ): Promise<Res> {
    const res = await app.inject({
      method,
      url: `/api${url}`,
      payload: body === undefined ? undefined : (body as Record<string, unknown>),
      headers: token ? { authorization: `Bearer ${token}` } : {},
      remoteAddress: ip,
    });
    return {
      status: res.statusCode,
      body: res.body ? (res.json() as Res['body']) : ({} as Res['body']),
    };
  }

  const signup = (over: Record<string, unknown> = {}) => ({
    pharmacyName: `Pharmacie de Sor ${suffix}`,
    city: 'Saint-Louis',
    address: '12 avenue Test',
    licenseNumber: 'AUT-2026-001',
    ownerFullName: 'Mariama Sow',
    email: `mariama.${suffix}@exemple.sn`,
    phone: '+221 77 123 45 67',
    plan: 'dispensation',
    ...over,
  });

  const ownerLogin = () =>
    call('POST', '/auth/email-login', {
      email: `mariama.${suffix}@exemple.sn`,
      password: PASSWORD,
      deviceId: device.id,
      deviceSecret: device.secret,
    });
  const linkFor = (to: string) =>
    new URL(
      mails
        .filter((m) => m.to === to && m.action)
        .at(-1)!
        .action!.url.replace('#/', ''),
    ).searchParams.get('jeton')!;
  const activation = (token: string) => ({
    token,
    firstName: 'Mariama',
    lastName: 'Sow',
    password: PASSWORD,
    deviceName: 'Ordinateur',
  });

  beforeAll(async () => {
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    await app.init();
    vi.stubEnv('EMAIL_PROVIDER', 'console');
    vi.spyOn(app.get(MailService), 'send').mockImplementation(async (m) => {
      mails.push(m);
      return true;
    });
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await app?.close();
  });

  it('connexion de l’équipe PHARVO : mot de passe, double authentification, nouveau mot de passe', async () => {
    const { temporaryPassword } = await app
      .get(PlatformAuthService)
      .createAdmin(email, 'Équipe PHARVO');
    const bad = await call('POST', '/platform/auth/login', { email, password: 'faux' });
    expect(bad.status).toBe(401);
    const login = await call('POST', '/platform/auth/login', {
      email,
      password: temporaryPassword,
    });
    expect(login.status).toBe(200);
    expect(login.body.mfa).toBe('enrollment_required');
    admin = login.body.token as string;

    expect((await call('GET', '/platform/signups', undefined, admin)).status).toBe(401);
    const setup = await call('POST', '/platform/auth/mfa/setup', undefined, admin);
    const secret = setup.body.secret as string;
    mfaSecret = secret;
    // Même code QR si l'on redemande avant activation (session expirée, rechargement…).
    expect((await call('POST', '/platform/auth/mfa/setup', undefined, admin)).body.secret).toBe(
      secret,
    );
    expect(
      (await call('POST', '/platform/auth/mfa/verify', { code: currentTotp(secret) }, admin))
        .status,
    ).toBe(200);
    // Mot de passe provisoire : rien d'autre n'est permis avant de le changer.
    expect((await call('GET', '/platform/signups', undefined, admin)).status).toBe(403);
    expect(
      (
        await call(
          'POST',
          '/platform/auth/password',
          { current: temporaryPassword, next: 'Pharvo-Admin-2026' },
          admin,
        )
      ).status,
    ).toBe(204);
    expect((await call('GET', '/platform/signups', undefined, admin)).status).toBe(200);
  });

  it('une officine envoie sa demande sans compte ; doublon et robot refusés', async () => {
    const r = await call('POST', '/signup', signup());
    expect(r.status).toBe(201);
    const dup = await call('POST', '/signup', signup({ ownerFullName: 'Autre Nom' }));
    expect(dup.status).toBe(409);
    const bot = await call(
      'POST',
      '/signup',
      signup({ email: 'robot@x.sn', website: 'http://spam' }),
    );
    expect(bot.status).toBe(201);
    const invalid = await call('POST', '/signup', signup({ email: 'pas-un-email' }));
    expect(invalid.status).toBe(400);

    const list = (await call('GET', '/platform/signups?status=pending', undefined, admin))
      .body as unknown as { email: string }[];
    expect(list.some((s) => s.email === `mariama.${suffix}@exemple.sn`)).toBe(true);
    expect(list.some((s) => s.email === 'robot@x.sn')).toBe(false);
  });

  it('la validation envoie un lien ; l’activation crée l’officine et 15 jours d’essai', async () => {
    const list = (await call('GET', '/platform/signups?status=pending', undefined, admin))
      .body as unknown as { id: string; email: string }[];
    const req = list.find((s) => s.email === `mariama.${suffix}@exemple.sn`)!;
    const ok = await call('POST', `/platform/signups/${req.id}/approve`, {}, admin);
    expect(ok.status).toBe(200);
    // L'administrateur ne voit jamais le lien ni un mot de passe.
    expect(ok.body).toEqual({ emailSent: true });
    const again = await call('POST', `/platform/signups/${req.id}/approve`, {}, admin);
    expect(again.status).toBe(409);

    const tenantNames = async () =>
      (
        (await call('GET', '/platform/tenants', undefined, admin)).body as unknown as {
          id: string;
          name: string;
        }[]
      ).filter((x) => x.name === `Pharmacie de Sor ${suffix}`);
    expect(await tenantNames()).toEqual([]);
    const done = await call('POST', '/activation', activation(linkFor(req.email)));
    expect(done.status).toBe(200);
    device = {
      id: (done.body.device as { id: string }).id,
      secret: done.body.secret as string,
    };
    tenantId = (await tenantNames())[0]!.id;

    const login = await ownerLogin();
    expect(login.status).toBe(200);

    const tenants = (await call('GET', '/platform/tenants', undefined, admin)).body as unknown as {
      id: string;
      subscription: { status: string; plan: string };
    }[];
    const t = tenants.find((x) => x.id === tenantId)!;
    expect(t.subscription).toMatchObject({ status: 'trial', plan: 'dispensation' });
  });

  it('une activation interrompue ne laisse ni officine ni lien perdu', async () => {
    const pharmacyName = `Pharmacie Interrompue ${suffix}`;
    await call('POST', '/signup', signup({ pharmacyName, email: `panne.${suffix}@exemple.sn` }));
    const pending = async () =>
      (
        (await call('GET', '/platform/signups?status=pending', undefined, admin))
          .body as unknown as { id: string; pharmacyName: string }[]
      ).find((s) => s.pharmacyName === pharmacyName);
    const count = async () =>
      app.get(DatabaseService).withPlatform(async (c) => {
        const { rows } = await c.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM tenants WHERE name = $1',
          [pharmacyName],
        );
        return rows[0]!.n;
      });
    const id = (await pending())!.id;

    expect((await call('POST', `/platform/signups/${id}/approve`, {}, admin)).status).toBe(200);
    const token = linkFor(`panne.${suffix}@exemple.sn`);

    // Panne à la toute dernière étape : l'officine et l'abonnement sont déjà écrits.
    const auth = app.get(PlatformAuthService);
    const audit = auth.audit.bind(auth);
    const spy = vi.spyOn(auth, 'audit').mockImplementation(async (...args) => {
      if (args[2] === 'signup.activated') throw new Error('panne simulée');
      return audit(...args);
    });
    expect((await call('POST', '/activation', activation(token))).status).toBe(500);
    spy.mockRestore();
    expect(await count()).toBe(0);

    // Deux clics simultanés sur le même lien, resté valable : une seule officine.
    const both = await Promise.all([
      call('POST', '/activation', activation(token)),
      call('POST', '/activation', activation(token)),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 410]);
    expect(await count()).toBe(1);
  });

  it('administration : après 5 codes faux, le bon code est refusé', async () => {
    const other = `admin-${randomUUID().slice(0, 8)}@pharvo.test`;
    const { temporaryPassword } = await app.get(PlatformAuthService).createAdmin(other, 'Autre');
    const token = (
      await call('POST', '/platform/auth/login', { email: other, password: temporaryPassword })
    ).body.token as string;
    const secret = (await call('POST', '/platform/auth/mfa/setup', undefined, token)).body
      .secret as string;
    const good = currentTotp(secret);
    const bad = good === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      const r = await call('POST', '/platform/auth/mfa/verify', { code: bad }, token);
      expect(r.status).toBe(401);
    }
    const locked = await call('POST', '/platform/auth/mfa/verify', { code: good }, token);
    expect(locked.status).toBe(423);
    expect((await call('GET', '/platform/auth/me', undefined, token)).status).toBe(401);
  });

  it('toutes les tables sont protégées par la RLS', async () => {
    const open = await app.get(DatabaseService).withPlatform(async (c) => {
      const { rows } = await c.query<{ relname: string }>(
        `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace
           AND relkind IN ('r', 'p') AND NOT relrowsecurity AND relname <> 'schema_migrations'`,
      );
      return rows.map((r) => r.relname);
    });
    expect(open).toEqual([]);
  });

  it('un compte d’officine n’entre jamais dans l’administration', async () => {
    const token = (await ownerLogin()).body.token as string;
    expect((await call('GET', '/platform/tenants', undefined, token)).status).toBe(401);
  });

  it('coordonnées publiques : lecture libre, modification par l’équipe PHARVO seulement', async () => {
    const pub = await call('GET', '/public/contacts');
    expect(pub.status).toBe(200);
    expect(pub.body).not.toHaveProperty('configured');
    expect(pub.body).toHaveProperty('whatsappButton');

    const token = (await ownerLogin()).body.token as string;
    expect((await call('POST', '/platform/contacts', { phone: 'x' }, token)).status).toBe(401);
    expect((await call('POST', '/platform/contacts', { phone: 'x' })).status).toBe(401);

    const invalid = await call(
      'POST',
      '/platform/contacts',
      { website: 'javascript:alert(1)' },
      admin,
    );
    expect(invalid.status).toBe(400);

    const saved = await call(
      'POST',
      '/platform/contacts',
      {
        phone: '+221 77 000 00 00',
        whatsappNumber: '+221 77 000 00 00',
        email: 'Contact@Exemple.sn',
        address: 'Saint-Louis',
        linkedin: 'https://www.linkedin.com/company/exemple/',
      },
      admin,
    );
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      configured: true,
      whatsappNumber: '221770000000',
      email: 'contact@exemple.sn',
      website: null,
    });
    const after = await call('GET', '/public/contacts');
    expect(after.body).toMatchObject({ phone: '+221 77 000 00 00', address: 'Saint-Louis' });
  });

  it('refuse une demande avec motif', async () => {
    await call('POST', '/signup', signup({ email: `refus.${suffix}@exemple.sn` }));
    const list = (await call('GET', '/platform/signups?status=pending', undefined, admin))
      .body as unknown as { id: string; email: string }[];
    const req = list.find((s) => s.email === `refus.${suffix}@exemple.sn`)!;
    expect(
      (await call('POST', `/platform/signups/${req.id}/reject`, { reason: 'x' }, admin)).status,
    ).toBe(400);
    expect(
      (
        await call(
          'POST',
          `/platform/signups/${req.id}/reject`,
          { reason: 'Officine introuvable au registre' },
          admin,
        )
      ).status,
    ).toBe(200);
  });

  it('bloque l’accès à la fin de l’essai, puis le rouvre après paiement', async () => {
    offset += 16 * DAY;
    const blocked = await ownerLogin();
    expect(blocked.status).toBe(402);
    expect(blocked.body.code).toBe('subscription_inactive');

    // L'administrateur se reconnecte (sa session a expiré pendant ces 16 jours).
    const relog = await call('POST', '/platform/auth/login', {
      email,
      password: 'Pharvo-Admin-2026',
    });
    expect(relog.body.mfa).toBe('required');
    admin = relog.body.token as string;
    expect(
      (await call('POST', '/platform/auth/mfa/verify', { code: currentTotp(mfaSecret) }, admin))
        .status,
    ).toBe(200);

    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Dakar' }).format(
      new Date(Date.now()),
    );
    const paidUntil = new Date(Date.parse(`${today}T00:00:00Z`) + 30 * DAY)
      .toISOString()
      .slice(0, 10);
    const paid = await call(
      'POST',
      `/platform/tenants/${tenantId}/subscription`,
      { action: 'activate', plan: 'garde', paidUntil, paymentRef: 'WAVE-889', amountXof: 39_900 },
      admin,
    );
    expect(paid.status).toBe(200);
    expect(paid.body.subscription).toMatchObject({ status: 'active', plan: 'garde' });
    expect((await ownerLogin()).status).toBe(200);

    const suspend = await call(
      'POST',
      `/platform/tenants/${tenantId}/subscription`,
      { action: 'suspend', reason: 'Test de suspension' },
      admin,
    );
    expect(suspend.status).toBe(200);
    expect((await ownerLogin()).status).toBe(402);
    await call(
      'POST',
      `/platform/tenants/${tenantId}/subscription`,
      { action: 'resume', reason: 'Fin du test' },
      admin,
    );
    expect((await ownerLogin()).status).toBe(200);

    const events = (
      await call('GET', `/platform/tenants/${tenantId}/subscription-events`, undefined, admin)
    ).body as unknown as { event: string }[];
    expect(events.map((e) => e.event)).toEqual([
      'subscription.resume',
      'subscription.suspend',
      'subscription.activate',
      'trial.started',
    ]);
  });
});
