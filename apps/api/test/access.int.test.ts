/**
 * Tests d'intégration du parcours d'accès simplifié (ADR-0032) : demande, décisions, activation,
 * connexion par e-mail, mot de passe oublié, ajout d'une adresse, isolation entre officines.
 * Ignorés si DATABASE_URL n'est pas défini ; toujours exécutés en CI.
 */
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { sha256Hex } from '../src/common/crypto';
import { DatabaseService } from '../src/database/database.service';
import { BootstrapService, type BootstrapResult } from '../src/identity/bootstrap.service';
import { currentTotp } from '../src/identity/secrets';
import { MailService, type Mail } from '../src/mail/mail.service';
import { PlatformAuthService } from '../src/platform/platform-auth.service';
import { acceptGivenPasswords } from './helpers';

const hasDb = Boolean(process.env.DATABASE_URL);
const HOUR = 3_600_000;
const PASSWORD = 'Officine-2026';

interface Res {
  status: number;
  body: Record<string, unknown> & { code?: string };
}
interface Access {
  device: { id: string };
  secret: string;
  session: { token: string; mfa: string };
}

describe.skipIf(!hasDb)('parcours d’accès simplifié (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let admin: string;
  let adminSecret: string;
  const adminEmail = `acces-${randomUUID().slice(0, 8)}@pharvo.test`;
  const run = randomUUID().slice(0, 6);
  const mails: Mail[] = [];
  let ipCount = 0;

  const realNow = Date.now.bind(Date);
  let offset = 0;
  const nextTotp = (secret: string) => {
    offset += 30_000;
    return currentTotp(secret, Date.now());
  };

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
      remoteAddress: `10.1.0.${++ipCount % 250}`,
    });
    return { status: res.statusCode, body: res.body ? (res.json() as Res['body']) : {} };
  }

  /** L'administrateur se reconnecte : sa session ne survit pas aux sauts d'horloge. */
  async function adminLogin() {
    const r = await call('POST', '/platform/auth/login', {
      email: adminEmail,
      password: 'Pharvo-Admin-2026',
    });
    admin = r.body.token as string;
    await call('POST', '/platform/auth/mfa/verify', { code: nextTotp(adminSecret) }, admin);
  }

  const address = (name: string) => `${name}.${run}@exemple.sn`;
  const mailsTo = (to: string) => mails.filter((m) => m.to === to);
  const tokenFor = (to: string) =>
    /jeton=([\w-]+)$/.exec(
      mailsTo(to)
        .filter((m) => m.action)
        .at(-1)!.action!.url,
    )![1]!;

  async function request(name: string, over: Record<string, unknown> = {}): Promise<string> {
    const r = await call('POST', '/signup', {
      pharmacyName: `Pharmacie ${name} ${run}`,
      city: 'Saint-Louis',
      address: '12 avenue Test',
      licenseNumber: 'AUT-2026-001',
      ownerFullName: 'Awa Diop',
      email: address(name),
      phone: '+221 77 123 45 67',
      ...over,
    });
    expect(r.status).toBe(201);
    return r.body.id as string;
  }

  const decide = (id: string, action: string, reason?: string) =>
    call('POST', `/platform/signups/${id}/${action}`, reason ? { reason } : {}, admin);

  const activation = (token: string, over: Record<string, unknown> = {}) => ({
    token,
    firstName: 'Awa',
    lastName: 'Diop',
    password: PASSWORD,
    deviceName: 'Ordinateur',
    ...over,
  });

  /** Officine complète : demande, validation, activation, double authentification. */
  async function openPharmacy(name: string) {
    const id = await request(name);
    expect((await decide(id, 'approve')).status).toBe(200);
    const r = await call('POST', '/activation', activation(tokenFor(address(name))));
    expect(r.status).toBe(200);
    const access = r.body as unknown as Access;
    expect(access.session.mfa).toBe('enrollment_required');
    const token = access.session.token;
    const setup = await call('POST', '/auth/mfa/setup', undefined, token);
    const mfaSecret = setup.body.secret as string;
    expect(
      (await call('POST', '/auth/mfa/activate', { code: nextTotp(mfaSecret) }, token)).status,
    ).toBe(204);
    return {
      id,
      email: address(name),
      token,
      mfaSecret,
      device: { ...access.device, secret: access.secret },
    };
  }

  const emailLogin = (
    email: string,
    password = PASSWORD,
    device?: { id: string; secret: string },
  ) =>
    call('POST', '/auth/email-login', {
      email,
      password,
      ...(device ? { deviceId: device.id, deviceSecret: device.secret } : {}),
    });

  const tenantCount = (name: string) =>
    app.get(DatabaseService).withPlatform(async (c) => {
      const { rows } = await c.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM tenants WHERE name = $1',
        [`Pharmacie ${name} ${run}`],
      );
      return rows[0]!.n;
    });

  beforeAll(async () => {
    vi.stubEnv('OWNER_MFA', 'required');
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    vi.stubEnv('EMAIL_PROVIDER', 'console');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    acceptGivenPasswords(app);
    vi.spyOn(app.get(MailService), 'send').mockImplementation(async (m) => {
      mails.push(m);
      return true;
    });

    const { temporaryPassword } = await app
      .get(PlatformAuthService)
      .createAdmin(adminEmail, 'Équipe PHARVO');
    admin = (
      await call('POST', '/platform/auth/login', { email: adminEmail, password: temporaryPassword })
    ).body.token as string;
    adminSecret = (await call('POST', '/platform/auth/mfa/setup', undefined, admin)).body
      .secret as string;
    await call('POST', '/platform/auth/mfa/verify', { code: nextTotp(adminSecret) }, admin);
    await call(
      'POST',
      '/platform/auth/password',
      { current: temporaryPassword, next: 'Pharvo-Admin-2026' },
      admin,
    );
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await app?.close();
  });

  describe('demande et décisions', () => {
    it('exige l’adresse et le numéro d’autorisation, sans demander d’identifiant', async () => {
      const base = {
        pharmacyName: 'Pharmacie X',
        city: 'Dakar',
        ownerFullName: 'Awa Diop',
        email: address('incomplet'),
        phone: '+221 77 123 45 67',
      };
      expect((await call('POST', '/signup', { ...base, address: 'Rue 1' })).status).toBe(400);
      expect((await call('POST', '/signup', { ...base, licenseNumber: 'A1' })).status).toBe(400);
    });

    it('suit les cinq statuts, prévient le demandeur et garde l’historique', async () => {
      const id = await request('statuts');
      expect(mailsTo(address('statuts'))).toHaveLength(1);

      expect((await decide(id, 'review')).status).toBe(200);
      expect((await decide(id, 'review')).status).toBe(409);
      expect((await decide(id, 'request-info')).status).toBe(400);
      expect((await decide(id, 'request-info', 'Autorisation illisible')).status).toBe(200);
      expect(mailsTo(address('statuts')).at(-1)!.lines.join(' ')).toContain(
        'Autorisation illisible',
      );
      // La demande reste ouverte : pas de deuxième demande pour la même adresse.
      expect(
        (
          await call('POST', '/signup', {
            pharmacyName: 'Doublon',
            city: 'Dakar',
            address: 'Rue 1',
            licenseNumber: 'A1',
            ownerFullName: 'Awa Diop',
            email: address('statuts'),
            phone: '+221 77 123 45 67',
          })
        ).status,
      ).toBe(409);
      expect((await decide(id, 'review')).status).toBe(200);
      expect((await decide(id, 'reject', 'Officine inconnue')).status).toBe(200);
      expect((await decide(id, 'approve')).status).toBe(409);
      expect(await tenantCount('statuts')).toBe(0);

      const history = (await call('GET', `/platform/signups/${id}/history`, undefined, admin))
        .body as unknown as { event: string; reason: string | null; adminName: string }[];
      expect(history.map((h) => h.event)).toEqual([
        'signup.rejected',
        'signup.in_review',
        'signup.info_requested',
        'signup.in_review',
        'signup.submitted',
      ]);
      expect(history[0]).toMatchObject({ reason: 'Officine inconnue', adminName: 'Équipe PHARVO' });
      expect((await call('GET', `/platform/signups/${id}/history`)).status).toBe(401);
    });

    it('sans service d’e-mail, la validation est refusée et la demande reste ouverte', async () => {
      const id = await request('sansmail');
      vi.stubEnv('EMAIL_PROVIDER', '');
      const r = await decide(id, 'approve');
      vi.stubEnv('EMAIL_PROVIDER', 'console');
      expect(r.status).toBe(503);
      expect(r.body.code).toBe('email_unavailable');
      expect((await decide(id, 'approve')).status).toBe(200);
    });
  });

  describe('activation', () => {
    it('refuse un lien inventé, remplacé ou expiré, et ne stocke que son empreinte', async () => {
      const id = await request('lien');
      await decide(id, 'approve');
      const first = tokenFor(address('lien'));
      const stored = await app.get(DatabaseService).withPlatform(async (c) => {
        const { rows } = await c.query<{ token_hash: string }>(
          'SELECT token_hash FROM account_tokens WHERE signup_id = $1',
          [id],
        );
        return rows.map((r) => r.token_hash);
      });
      expect(stored).toEqual([sha256Hex(first)]);

      const fake = await call('POST', '/activation', activation('x'.repeat(43)));
      expect(fake.status).toBe(410);
      const preview = await call('POST', '/activation/preview', { token: first });
      expect(preview.body).toEqual({
        pharmacyName: `Pharmacie lien ${run}`,
        ownerFullName: 'Awa Diop',
        email: address('lien'),
      });

      expect((await decide(id, 'activation-link')).status).toBe(200);
      const second = tokenFor(address('lien'));
      expect((await call('POST', '/activation', activation(first))).status).toBe(410);

      offset += 49 * HOUR;
      expect((await call('POST', '/activation', activation(second))).status).toBe(410);
      expect(await tenantCount('lien')).toBe(0);
      await adminLogin();
      expect((await decide(id, 'activation-link')).status).toBe(200);
      expect(
        (await call('POST', '/activation', activation(tokenFor(address('lien'))))).status,
      ).toBe(200);
    });

    it('ne laisse choisir ni l’officine ni l’adresse, et ne sert qu’une fois', async () => {
      const id = await request('unique');
      await decide(id, 'approve');
      const token = tokenFor(address('unique'));
      for (const extra of [
        { tenantId: randomUUID() },
        { signupId: randomUUID() },
        { email: 'pirate@exemple.sn' },
      ]) {
        expect((await call('POST', '/activation', activation(token, extra))).status).toBe(400);
      }
      const weak = await call('POST', '/activation', activation(token, { password: 'court' }));
      expect(weak.status).toBe(400);

      expect((await call('POST', '/activation', activation(token))).status).toBe(200);
      expect((await call('POST', '/activation', activation(token))).status).toBe(410);
      expect((await decide(id, 'activation-link')).status).toBe(409);
      expect(await tenantCount('unique')).toBe(1);
    });

    it('n’ouvre rien avant la double authentification', async () => {
      const id = await request('mfa');
      await decide(id, 'approve');
      const r = await call('POST', '/activation', activation(tokenFor(address('mfa'))));
      const { session } = r.body as unknown as Access;
      expect((await call('GET', '/users', undefined, session.token)).status).toBe(401);
      // Activation abandonnée : depuis un autre appareil, le mot de passe seul n'ouvre rien…
      expect((await emailLogin(address('mfa'))).status).toBe(403);
      // …mais « mot de passe oublié » ramène à cette étape.
      await call('POST', '/auth/password-reset', { email: address('mfa') });
      const reset = await call('POST', '/auth/password-reset/confirm', {
        token: tokenFor(address('mfa')),
        password: 'Nouveau-2026-x',
        deviceName: 'Téléphone',
      });
      expect((reset.body.access as Access).session.mfa).toBe('enrollment_required');
    });
  });

  describe('connexion par e-mail', () => {
    it('appareil connu : e-mail et mot de passe ; nouvel appareil : code en plus', async () => {
      const p = await openPharmacy('connexion');
      const known = await emailLogin(p.email.toUpperCase(), PASSWORD, p.device);
      expect(known.status).toBe(200);
      expect(known.body.mfa).toBe('none');
      expect((await call('GET', '/users', undefined, known.body.token as string)).status).toBe(200);
      expect(
        (await call('GET', '/auth/me', undefined, known.body.token as string)).body.email,
      ).toBe(p.email);

      const unknown = await emailLogin(p.email);
      expect(unknown.status).toBe(403);
      expect(unknown.body.code).toBe('new_device');
      expect(unknown.body).not.toHaveProperty('token');
      const enroll = (code: string) =>
        call('POST', '/auth/enroll-device', {
          login: p.email,
          password: PASSWORD,
          code,
          deviceName: 'Téléphone',
          kind: 'backoffice',
        });
      expect((await enroll('000000')).status).toBe(401);
      const added = await enroll(nextTotp(p.mfaSecret));
      expect(added.status).toBe(200);
      const phone = {
        id: (added.body.device as { id: string }).id,
        secret: added.body.secret as string,
      };
      expect((await emailLogin(p.email, PASSWORD, phone)).body.mfa).toBe('none');
      expect(
        (await emailLogin(p.email, PASSWORD, { id: phone.id, secret: 'faux' })).body.code,
      ).toBe('new_device');
    });

    it('même réponse pour une adresse inconnue et un mauvais mot de passe, puis blocage', async () => {
      const p = await openPharmacy('force');
      const unknown = await emailLogin(address('personne'), 'faux');
      const wrong = await emailLogin(p.email, 'faux');
      expect(unknown.status).toBe(401);
      expect(wrong).toEqual(unknown);
      for (let i = 0; i < 4; i++) await emailLogin(p.email, 'faux');
      expect((await emailLogin(p.email, PASSWORD, p.device)).status).toBe(423);
    });

    it('une officine n’accède jamais aux données ni aux appareils d’une autre', async () => {
      const a = await openPharmacy('isoa');
      const b = await openPharmacy('isob');
      // L'appareil de B ne vaut rien pour le compte de A.
      expect((await emailLogin(a.email, PASSWORD, b.device)).body.code).toBe('new_device');
      const list = async (token: string) =>
        (await call('GET', '/users', undefined, token)).body as unknown as {
          id: string;
        }[];
      const usersA = await list(a.token);
      const usersB = await list(b.token);
      expect(usersA).toHaveLength(1);
      expect(usersB).toHaveLength(1);
      expect(usersA[0]!.id).not.toBe(usersB[0]!.id);
      const cross = await call(
        'POST',
        `/users/${usersB[0]!.id}/suspend`,
        { reason: 'Tentative' },
        a.token,
      );
      expect(cross.status).toBe(404);
    });
  });

  describe('mot de passe oublié', () => {
    it('ne révèle pas si l’adresse existe', async () => {
      const r = await call('POST', '/auth/password-reset', { email: address('inconnue') });
      expect(r.status).toBe(202);
      expect(r.body).toEqual({ sent: true });
      expect(mailsTo(address('inconnue'))).toEqual([]);
    });

    it('remplace le mot de passe, ferme les sessions et redemande le code', async () => {
      const p = await openPharmacy('oubli');
      expect((await call('POST', '/auth/password-reset', { email: p.email })).status).toBe(202);
      const link = tokenFor(p.email);
      const confirm = (token: string) =>
        call('POST', '/auth/password-reset/confirm', {
          token,
          password: 'Nouveau-2026-x',
          deviceName: 'Ordinateur',
        });
      // Un lien d'un autre usage ne sert pas ici.
      expect((await call('POST', '/auth/email/confirm', { token: link })).status).toBe(410);
      const ok = await confirm(link);
      expect(ok.status).toBe(200);
      expect(ok.body).toEqual({ access: null });
      expect((await confirm(link)).status).toBe(410);

      expect((await call('GET', '/auth/me', undefined, p.token)).status).toBe(401);
      expect((await emailLogin(p.email, PASSWORD, p.device)).status).toBe(401);
      expect((await emailLogin(p.email, 'Nouveau-2026-x', p.device)).body.mfa).toBe('required');

      await call('POST', '/auth/password-reset', { email: p.email });
      const late = tokenFor(p.email);
      offset += HOUR + 1000;
      expect((await confirm(late)).status).toBe(410);
    });

    it('limite les demandes répétées pour une même adresse', async () => {
      await adminLogin();
      const p = await openPharmacy('rafale');
      const before = mailsTo(p.email).length;
      for (let i = 0; i < 5; i++) await call('POST', '/auth/password-reset', { email: p.email });
      expect(mailsTo(p.email).length - before).toBeLessThanOrEqual(3);
    });
  });

  describe('comptes existants', () => {
    let old: BootstrapResult;
    let token: string;
    const oldLogin = () =>
      call('POST', '/auth/login', {
        deviceId: old.device.id,
        deviceSecret: old.device.secret,
        login: `ancien.${run}`,
        password: old.owner.temporaryPassword,
      });

    beforeAll(async () => {
      old = await app.get(BootstrapService).bootstrap({
        pharmacyName: `Pharmacie ancienne ${run}`,
        ownerFullName: 'Ibrahima Ba',
        ownerLogin: `ancien.${run}`,
      });
      token = (await oldLogin()).body.token as string;
      const setup = await call('POST', '/auth/mfa/setup', undefined, token);
      await call(
        'POST',
        '/auth/mfa/activate',
        { code: nextTotp(setup.body.secret as string) },
        token,
      );
    });

    it('l’ancien identifiant marche toujours ; l’adresse ne compte qu’une fois vérifiée', async () => {
      const email = address('ancien');
      const ask = (password: string) => call('POST', '/auth/email', { email, password }, token);
      expect((await ask('faux')).status).toBe(403);
      expect((await ask(old.owner.temporaryPassword)).status).toBe(202);
      expect((await emailLogin(email, old.owner.temporaryPassword, old.device)).status).toBe(401);

      const link = tokenFor(email);
      expect((await call('POST', '/auth/email/preview', { token: link })).body).toEqual({
        email,
        fullName: 'Ibrahima Ba',
        pharmacyName: `Pharmacie ancienne ${run}`,
      });
      expect((await call('POST', '/auth/email/confirm', { token: link })).status).toBe(200);
      expect((await emailLogin(email, old.owner.temporaryPassword, old.device)).status).toBe(200);
      expect((await oldLogin()).status).toBe(200);
    });

    it('une adresse ne sert qu’à un seul compte', async () => {
      const p = await openPharmacy('prise');
      await call(
        'POST',
        '/auth/email',
        { email: p.email, password: old.owner.temporaryPassword },
        token,
      );
      const r = await call('POST', '/auth/email/confirm', { token: tokenFor(p.email) });
      expect(r.status).toBe(409);
    });
  });

  describe('titulaire sans code à 6 chiffres (ADR-0033, réglage par défaut)', () => {
    const enroll = (login: string, password = PASSWORD, kind = 'backoffice') =>
      call('POST', '/auth/enroll-device', { login, password, deviceName: 'Appareil', kind });
    beforeAll(() => vi.stubEnv('OWNER_MFA', ''));
    afterAll(() => vi.stubEnv('OWNER_MFA', 'required'));

    it('activation, puis e-mail et mot de passe sur tout appareil, caisse comprise', async () => {
      const id = await request('simple');
      await decide(id, 'approve');
      const mail = address('simple');
      const opened = await call('POST', '/activation', activation(tokenFor(mail)));
      const { session } = opened.body as unknown as Access;
      expect(session.mfa).toBe('none');
      expect((await call('GET', '/users', undefined, session.token)).status).toBe(200);
      expect((await call('GET', '/auth/me', undefined, session.token)).body.mfaVerified).toBe(true);

      expect((await emailLogin(mail)).body.code).toBe('new_device');
      const added = await enroll(mail);
      expect(added.status).toBe(200);
      const token = (added.body.session as { token: string }).token;
      expect((await call('GET', '/users', undefined, token)).status).toBe(200);
      const device = {
        id: (added.body.device as { id: string }).id,
        secret: added.body.secret as string,
      };
      expect((await emailLogin(mail, PASSWORD, device)).body.mfa).toBe('none');
      const till = await enroll(mail, PASSWORD, 'pos');
      expect(till.status).toBe(200);
      expect(till.body.session).toBeNull();
    });

    it('un compte qui avait activé le code n’en a plus besoin', async () => {
      vi.stubEnv('OWNER_MFA', 'required');
      const p = await openPharmacy('code-inutile');
      expect((await enroll(p.email)).body.code).toBe('mfa_code_required');
      vi.stubEnv('OWNER_MFA', '');
      expect((await enroll(p.email)).status).toBe(200);
      expect((await emailLogin(p.email, PASSWORD, p.device)).body.mfa).toBe('none');
    });

    it('le mot de passe reste vérifié : cinq erreurs bloquent le compte', async () => {
      const id = await request('essais');
      await decide(id, 'approve');
      const mail = address('essais');
      await call('POST', '/activation', activation(tokenFor(mail)));
      for (let i = 0; i < 5; i++) expect((await enroll(mail, 'Mauvais-2026-x')).status).toBe(401);
      expect((await enroll(mail)).status).toBe(423);
    });

    it('mot de passe oublié : ferme les sessions, puis connexion avec le nouveau', async () => {
      const id = await request('oubli-simple');
      await decide(id, 'approve');
      const mail = address('oubli-simple');
      const opened = await call('POST', '/activation', activation(tokenFor(mail)));
      const old = (opened.body as unknown as Access).session.token;
      await call('POST', '/auth/password-reset', { email: mail });
      const reset = await call('POST', '/auth/password-reset/confirm', {
        token: tokenFor(mail),
        password: 'Nouveau-2026-x',
        deviceName: 'Téléphone',
      });
      expect(reset.body.access).toBeNull();
      expect((await call('GET', '/users', undefined, old)).status).toBe(401);
      expect((await enroll(mail)).status).toBe(401);
      expect((await enroll(mail, 'Nouveau-2026-x')).status).toBe(200);
    });
  });

  describe('mot de passe administrateur oublié', () => {
    const login = (password: string) =>
      call('POST', '/platform/auth/login', { email: adminEmail, password });
    const reset = (newPhone?: boolean) =>
      app.get(PlatformAuthService).resetAdmin(adminEmail.toUpperCase(), newPhone);

    it('ferme les sessions, garde la double authentification et impose un nouveau choix', async () => {
      await adminLogin();
      expect((await call('GET', '/platform/signups', undefined, admin)).status).toBe(200);
      const { email, temporaryPassword } = await reset();
      expect(email).toBe(adminEmail);
      expect((await call('GET', '/platform/signups', undefined, admin)).status).toBe(401);
      expect((await login('Pharvo-Admin-2026')).status).toBe(401);

      const r = await login(temporaryPassword);
      expect(r.body.mfa).toBe('required');
      const token = r.body.token as string;
      await call('POST', '/platform/auth/mfa/verify', { code: nextTotp(adminSecret) }, token);
      expect((await call('GET', '/platform/signups', undefined, token)).status).toBe(403);
      const next = { current: temporaryPassword, next: 'Pharvo-Admin-2026' };
      expect((await call('POST', '/platform/auth/password', next, token)).status).toBeLessThan(300);
      expect((await call('GET', '/platform/signups', undefined, token)).status).toBe(200);
    });

    it('téléphone perdu : la double authentification est à refaire ; compte inconnu refusé', async () => {
      const { temporaryPassword } = await reset(true);
      expect((await login(temporaryPassword)).body.mfa).toBe('enrollment_required');
      await expect(app.get(PlatformAuthService).resetAdmin('inconnu@pharvo.test')).rejects.toThrow(
        'Aucun compte actif',
      );
    });
  });

  // En dernier : ces demandes comptent dans les limites, puis sont vieillies.
  describe('limites des demandes publiques', () => {
    const post = (name: string, ip: string) =>
      app.inject({
        method: 'POST',
        url: '/api/signup',
        remoteAddress: ip,
        payload: {
          pharmacyName: `Limite ${run}`,
          city: 'Dakar',
          address: 'Rue 1',
          licenseNumber: 'A1',
          ownerFullName: 'Awa Diop',
          email: address(name),
          phone: '+221 77 123 45 67',
        },
      });
    const age = (hours: number) =>
      app.get(DatabaseService).withPlatform((c) =>
        c.query(
          `UPDATE signup_requests SET created_at = now() - make_interval(hours => $2)
           WHERE pharmacy_name = $1`,
          [`Limite ${run}`, hours],
        ),
      );
    afterAll(() => age(48));

    it('des envois simultanés pour la même adresse e-mail ne créent qu’une demande', async () => {
      const codes = await Promise.all(
        [1, 2, 3, 4].map(async () => (await post('double', '10.9.0.1')).statusCode),
      );
      expect(codes.sort()).toEqual([201, 409, 409, 409]);
    });

    it('une adresse partagée sert à 30 demandes par heure, même simultanées', async () => {
      const shared = '10.9.0.2';
      const codes = await Promise.all(
        Array.from({ length: 33 }, async (_, n) => (await post(`p${n}`, shared)).statusCode),
      );
      expect(codes.filter((c) => c === 201)).toHaveLength(30);
      expect(codes.filter((c) => c === 409)).toHaveLength(3);
      // Les autres connexions ne sont pas touchées.
      expect((await post('ailleurs', '10.9.0.3')).statusCode).toBe(201);
      await age(2);
      expect((await post('plus-tard', shared)).statusCode).toBe(201);
    });

    it('au-delà de 30 demandes sur 24 h, la demande est gardée sans accusé de réception', async () => {
      expect((await post('hors-quota', '10.9.0.4')).statusCode).toBe(201);
      expect(mailsTo(address('hors-quota'))).toHaveLength(0);
      await age(48);
      expect((await post('sous-quota', '10.9.0.4')).statusCode).toBe(201);
      expect(mailsTo(address('sous-quota'))).toHaveLength(1);
    });
  });
});
