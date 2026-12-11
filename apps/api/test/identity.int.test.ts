/**
 * Tests d'intégration de l'identité (S2) : API HTTP complète contre PostgreSQL.
 * Ignorés si DATABASE_URL n'est pas défini ; toujours exécutés en CI.
 */
import 'reflect-metadata';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { DatabaseService } from '../src/database/database.service';
import { AccessLogService } from '../src/identity/access-log.service';
import { BootstrapService, type BootstrapResult } from '../src/identity/bootstrap.service';
import { currentTotp } from '../src/identity/secrets';
import { JournalService } from '../src/journal/journal.service';

const hasDb = Boolean(process.env.DATABASE_URL);

interface Res {
  status: number;
  body: Record<string, unknown> & { code?: string };
}

describe.skipIf(!hasDb)('identité, sessions et MFA (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let journal: JournalService;
  let accessLog: AccessLogService;
  let a: BootstrapResult;
  let ownerToken: string;
  let ownerSecret: string;
  let pos: { id: string; secret: string };
  let cashier: { id: string; token: string };

  // Horloge simulée : chaque code TOTP est généré sur un nouveau pas de 30 s (anti-rejeu).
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
    });
    return { status: res.statusCode, body: res.body ? (res.json() as Res['body']) : {} };
  }

  const login = (dev: { id: string; secret: string }, user: string, password: string) =>
    call('POST', '/auth/login', {
      deviceId: dev.id,
      deviceSecret: dev.secret,
      login: user,
      password,
    });

  async function enrolledOwnerToken(
    b: BootstrapResult,
  ): Promise<{ token: string; secret: string }> {
    const r = await login(b.device, b.owner.login, b.owner.temporaryPassword);
    const token = r.body.token as string;
    const setup = await call('POST', '/auth/mfa/setup', undefined, token);
    const secret = setup.body.secret as string;
    expect(
      (await call('POST', '/auth/mfa/activate', { code: nextTotp(secret) }, token)).status,
    ).toBe(204);
    return { token, secret };
  }

  beforeAll(async () => {
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    journal = app.get(JournalService);
    accessLog = app.get(AccessLogService);
    a = await app.get(BootstrapService).bootstrap({
      pharmacyName: 'Pharmacie du Fleuve (test)',
      ownerFullName: 'Awa Diop',
      ownerLogin: 'awa.diop',
    });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
  });

  describe('titulaire : double authentification obligatoire', () => {
    it('exige l’enrôlement MFA avant tout accès', async () => {
      const r = await login(a.device, 'awa.diop', a.owner.temporaryPassword);
      expect(r.status).toBe(200);
      expect(r.body.mfa).toBe('enrollment_required');
      const token = r.body.token as string;

      expect((await call('GET', '/users', undefined, token)).body.code).toBe(
        'mfa_enrollment_required',
      );

      const setup = await call('POST', '/auth/mfa/setup', undefined, token);
      expect(setup.status).toBe(200);
      expect(setup.body.otpauthUri).toMatch(/^otpauth:\/\/totp\/PHARVO:awa\.diop\?/);
      ownerSecret = setup.body.secret as string;

      const bad = await call('POST', '/auth/mfa/activate', { code: '000000' }, token);
      expect(bad.status).toBe(401);
      expect(
        (await call('POST', '/auth/mfa/activate', { code: nextTotp(ownerSecret) }, token)).status,
      ).toBe(204);
      expect((await call('GET', '/users', undefined, token)).status).toBe(200);
      expect((await call('POST', '/auth/mfa/setup', undefined, token)).status).toBe(409);
    });

    it('demande un code à chaque connexion et refuse un code rejoué', async () => {
      const r = await login(a.device, 'awa.diop', a.owner.temporaryPassword);
      expect(r.body.mfa).toBe('required');
      const token = r.body.token as string;
      expect((await call('GET', '/users', undefined, token)).body.code).toBe('mfa_required');

      const code = nextTotp(ownerSecret);
      expect((await call('POST', '/auth/mfa/verify', { code }, token)).status).toBe(204);
      expect((await call('GET', '/users', undefined, token)).status).toBe(200);

      const other = (await login(a.device, 'awa.diop', a.owner.temporaryPassword)).body
        .token as string;
      const replay = await call('POST', '/auth/mfa/verify', { code }, other);
      expect(replay.body.code).toBe('invalid_mfa_code');
      ownerToken = token;
    });
  });

  describe('comptes nominatifs et postes', () => {
    it('le titulaire enregistre un poste de caisse et crée un caissier', async () => {
      const dev = await call('POST', '/devices', { name: 'Caisse 1', kind: 'pos' }, ownerToken);
      expect(dev.status).toBe(201);
      pos = { id: (dev.body.device as { id: string }).id, secret: dev.body.secret as string };

      const created = await call(
        'POST',
        '/users',
        { fullName: 'Moussa Fall', login: 'moussa.fall', password: 'Caisse2026x', pin: '4826' },
        ownerToken,
      );
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ login: 'moussa.fall', status: 'active', hasPin: true });
      expect(created.body).not.toHaveProperty('passwordHash');

      const dup = await call(
        'POST',
        '/users',
        { fullName: 'Autre', login: 'moussa.fall', password: 'Caisse2026x' },
        ownerToken,
      );
      expect(dup.status).toBe(409);

      const pin = await call('POST', '/auth/pin-login', {
        deviceId: pos.id,
        deviceSecret: pos.secret,
        login: 'moussa.fall',
        pin: '4826',
      });
      expect(pin.status).toBe(200);
      expect(pin.body.mfa).toBe('none');
      cashier = { id: created.body.id as string, token: pin.body.token as string };
    });

    it('le PIN est refusé sur un poste back-office', async () => {
      const r = await call('POST', '/auth/pin-login', {
        deviceId: a.device.id,
        deviceSecret: a.device.secret,
        login: 'moussa.fall',
        pin: '4826',
      });
      expect(r.status).toBe(403);
    });

    it('un caissier ne peut pas gérer les comptes, et le refus est journalisé', async () => {
      const r = await call(
        'POST',
        '/users',
        { fullName: 'X', login: 'pirate', password: 'Pirate2026x' },
        cashier.token,
      );
      expect(r.status).toBe(403);
      const log = await accessLog.list(a.tenantId, 20);
      expect(log.some((e) => e.event === 'access.denied' && e.userId === cashier.id)).toBe(true);
    });

    it('un poste inconnu ou un secret faux est refusé', async () => {
      expect(
        (await login({ id: pos.id, secret: 'faux' }, 'moussa.fall', 'Caisse2026x')).body.code,
      ).toBe('device_not_authorized');
      expect(
        (
          await login(
            { id: '00000000-0000-4000-8000-000000000000', secret: 'x' },
            'moussa.fall',
            'Caisse2026x',
          )
        ).body.code,
      ).toBe('device_not_authorized');
    });
  });

  describe('suspension, désactivation et révocation immédiates', () => {
    it('suspendre coupe immédiatement les sessions et exige un motif', async () => {
      expect((await call('GET', '/auth/me', undefined, cashier.token)).status).toBe(200);
      expect((await call('POST', `/users/${cashier.id}/suspend`, {}, ownerToken)).status).toBe(400);

      const r = await call(
        'POST',
        `/users/${cashier.id}/suspend`,
        { reason: 'Écart de caisse en cours d’analyse' },
        ownerToken,
      );
      expect(r.status).toBe(200);
      expect(r.body.status).toBe('suspended');

      expect((await call('GET', '/auth/me', undefined, cashier.token)).body.code).toBe(
        'session_revoked',
      );
      expect((await login(pos, 'moussa.fall', 'Caisse2026x')).status).toBe(401);

      const ops = await journal.list(a.tenantId);
      const op = ops.find((o) => o.type === 'user.suspended');
      expect(op).toMatchObject({
        authorId: a.owner.id,
        reason: 'Écart de caisse en cours d’analyse',
        payload: { userId: cashier.id, previousStatus: 'active', newStatus: 'suspended' },
      });
    });

    it('réactiver rétablit l’accès', async () => {
      await call(
        'POST',
        `/users/${cashier.id}/reactivate`,
        { reason: 'Écart expliqué' },
        ownerToken,
      );
      const r = await login(pos, 'moussa.fall', 'Caisse2026x');
      expect(r.status).toBe(200);
      cashier.token = r.body.token as string;
    });

    it('le titulaire voit et révoque une session ouverte', async () => {
      const list = await call('GET', '/auth/sessions', undefined, ownerToken);
      const sessions = list.body as unknown as { id: string; userId: string }[];
      const target = sessions.find((s) => s.userId === cashier.id);
      expect(target).toBeDefined();
      expect(
        (await call('POST', `/auth/sessions/${target!.id}/revoke`, undefined, ownerToken)).status,
      ).toBe(204);
      expect((await call('GET', '/auth/me', undefined, cashier.token)).status).toBe(401);
    });

    it('retirer un poste révoque ses sessions et bloque les connexions', async () => {
      const pin = await call('POST', '/auth/pin-login', {
        deviceId: pos.id,
        deviceSecret: pos.secret,
        login: 'moussa.fall',
        pin: '4826',
      });
      const token = pin.body.token as string;
      const r = await call(
        'POST',
        `/devices/${pos.id}/revoke`,
        { reason: 'Poste volé' },
        ownerToken,
      );
      expect(r.body.status).toBe('revoked');
      expect((await call('GET', '/auth/me', undefined, token)).status).toBe(401);
      expect((await login(pos, 'moussa.fall', 'Caisse2026x')).body.code).toBe(
        'device_not_authorized',
      );
    });

    it('un compte désactivé reste consultable mais ne peut plus se connecter', async () => {
      await call(
        'POST',
        `/users/${cashier.id}/disable`,
        { reason: 'Départ de l’employé' },
        ownerToken,
      );
      const users = (await call('GET', '/users', undefined, ownerToken)).body as unknown as {
        id: string;
        status: string;
      }[];
      expect(users.find((u) => u.id === cashier.id)?.status).toBe('disabled');
      expect((await login(a.device, 'moussa.fall', 'Caisse2026x')).status).toBe(401);
    });

    it('le titulaire ne peut pas modifier son propre statut', async () => {
      expect(
        (
          await call(
            'POST',
            `/users/${a.owner.id}/suspend`,
            { reason: 'Test interdit' },
            ownerToken,
          )
        ).status,
      ).toBe(400);
    });
  });

  describe('ajout d’un appareil avec le compte du titulaire', () => {
    const enroll = (body: Record<string, unknown>) =>
      call('POST', '/auth/enroll-device', {
        login: 'awa.diop',
        password: a.owner.temporaryPassword,
        deviceName: 'Téléphone du titulaire',
        kind: 'backoffice',
        ...body,
      });

    it('refuse un mauvais code ou un mauvais mot de passe, sans rien créer', async () => {
      const before = (await call('GET', '/devices', undefined, ownerToken)).body.length;
      expect((await enroll({ code: '000000' })).body.code).toBe('invalid_mfa_code');
      const badPassword = await enroll({ password: 'Mauvais2026x', code: nextTotp(ownerSecret) });
      expect(badPassword.status).toBe(401);
      expect(badPassword.body.code).toBe('invalid_credentials');
      expect((await call('GET', '/devices', undefined, ownerToken)).body.length).toBe(before);
    });

    it('ajoute l’appareil et ouvre directement la session du titulaire', async () => {
      const r = await enroll({ code: nextTotp(ownerSecret) });
      expect(r.status).toBe(200);
      const session = r.body.session as { token: string; mfa: string };
      expect(session.mfa).toBe('none');
      expect((await call('GET', '/users', undefined, session.token)).status).toBe(200);
      const device = { id: (r.body.device as { id: string }).id, secret: r.body.secret as string };
      const again = await login(device, 'awa.diop', a.owner.temporaryPassword);
      expect(again.status).toBe(200);
      const events = (await accessLog.list(a.tenantId, 50)).map((e) => e.event);
      expect(events).toContain('device.enrolled');
    });

    it('un poste de caisse ajouté ainsi n’ouvre pas de session', async () => {
      const r = await enroll({ code: nextTotp(ownerSecret), kind: 'pos', deviceName: 'Caisse 2' });
      expect(r.status).toBe(200);
      expect(r.body.session).toBeNull();
    });

    it('un employé ne peut pas ajouter d’appareil', async () => {
      const r = await call('POST', '/auth/enroll-device', {
        login: 'moussa.fall',
        password: 'Caisse2026x',
        code: '123456',
        deviceName: 'Mon téléphone',
        kind: 'backoffice',
      });
      expect(r.status).toBe(401);
    });
  });

  describe('protection contre la force brute', () => {
    it('verrouille le compte après 5 échecs et journalise chaque tentative', async () => {
      await call(
        'POST',
        '/users',
        { fullName: 'Fatou Ndiaye', login: 'fatou', password: 'Vendeuse2026' },
        ownerToken,
      );
      for (let i = 0; i < 5; i++) {
        expect((await login(a.device, 'fatou', 'mauvais-mot-2026')).status).toBe(401);
      }
      const locked = await login(a.device, 'fatou', 'Vendeuse2026');
      expect(locked.status).toBe(423);
      const failures = (await accessLog.list(a.tenantId, 50)).filter(
        (e) => e.event === 'login.failure' && e.detail.login === 'fatou',
      );
      expect(failures.length).toBeGreaterThanOrEqual(6);
    });

    it('un identifiant inconnu donne la même réponse qu’un mauvais mot de passe', async () => {
      const r = await login(a.device, 'inconnu', 'Nimporte2026');
      expect(r.status).toBe(401);
      expect(r.body.code).toBe('invalid_credentials');
    });
  });

  describe('changement de mot de passe', () => {
    it('vérifie l’ancien mot de passe et révoque les autres sessions', async () => {
      const other = (await login(a.device, 'awa.diop', a.owner.temporaryPassword)).body
        .token as string;
      expect(
        (
          await call(
            'POST',
            '/auth/password',
            { currentPassword: 'faux', newPassword: 'NouveauMdp2026' },
            ownerToken,
          )
        ).status,
      ).toBe(401);
      expect(
        (
          await call(
            'POST',
            '/auth/password',
            { currentPassword: a.owner.temporaryPassword, newPassword: 'NouveauMdp2026' },
            ownerToken,
          )
        ).status,
      ).toBe(204);
      expect((await call('GET', '/auth/me', undefined, other)).status).toBe(401);
      expect((await login(a.device, 'awa.diop', 'NouveauMdp2026')).status).toBe(200);
    });

    it('marque le mot de passe provisoire jusqu’à son remplacement', async () => {
      const owner = ownerToken;
      expect((await call('GET', '/auth/me', undefined, owner)).body.mustChangePassword).toBe(false);
      const created = await call(
        'POST',
        '/users',
        { fullName: 'Ndeye Provisoire', login: 'ndeye.prov', password: 'Provisoire2026' },
        owner,
      );
      expect(created.status).toBe(201);
      const token = (await login(a.device, 'ndeye.prov', 'Provisoire2026')).body.token as string;
      expect((await call('GET', '/auth/me', undefined, token)).body.mustChangePassword).toBe(true);
      const same = await call(
        'POST',
        '/auth/password',
        { currentPassword: 'Provisoire2026', newPassword: 'Provisoire2026' },
        token,
      );
      expect(same.status).toBe(400);
      expect(
        (
          await call(
            'POST',
            '/auth/password',
            { currentPassword: 'Provisoire2026', newPassword: 'MonSecret2026' },
            token,
          )
        ).status,
      ).toBe(204);
      expect((await call('GET', '/auth/me', undefined, token)).body.mustChangePassword).toBe(false);
    });
  });

  describe('isolation entre officines', () => {
    it('le titulaire d’une autre officine ne voit ni ne modifie les comptes de la première', async () => {
      const b = await app.get(BootstrapService).bootstrap({
        pharmacyName: 'Pharmacie B (test)',
        ownerFullName: 'Ibrahima Sarr',
        ownerLogin: 'awa.diop', // même identifiant, autre officine : autorisé
      });
      const { token } = await enrolledOwnerToken(b);
      const users = (await call('GET', '/users', undefined, token)).body as unknown as {
        id: string;
      }[];
      expect(users.map((u) => u.id)).toEqual([b.owner.id]);
      expect(
        (
          await call(
            'POST',
            `/users/${cashier.id}/reactivate`,
            { reason: 'Tentative croisée' },
            token,
          )
        ).status,
      ).toBe(404);
      const sessions = (await call('GET', '/auth/sessions', undefined, token)).body as unknown as {
        userId: string;
      }[];
      expect(sessions.every((s) => s.userId === b.owner.id)).toBe(true);
    });
  });

  describe('traçabilité', () => {
    it('chaque changement de compte et de poste est au journal, chaîne intègre', async () => {
      const types = (await journal.list(a.tenantId)).map((o) => o.type);
      expect(types).toEqual(
        expect.arrayContaining([
          'user.created',
          'device.registered',
          'user.mfa_enabled',
          'user.suspended',
          'user.reactivated',
          'device.revoked',
          'user.disabled',
        ]),
      );
      expect((await journal.verify(a.tenantId)).ok).toBe(true);
    });

    it('le journal des accès est append-only', async () => {
      const db = app.get(DatabaseService);
      await expect(db.withPlatform((c) => c.query('DELETE FROM access_log'))).rejects.toThrow(
        /append-only/,
      );
    });
  });
});
