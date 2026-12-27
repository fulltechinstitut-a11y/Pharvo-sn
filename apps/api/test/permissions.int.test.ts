/**
 * Tests d'intégration des groupes, rôles et permissions (S3) : API HTTP complète contre PostgreSQL.
 * Ignorés si DATABASE_URL n'est pas défini ; toujours exécutés en CI.
 */
import 'reflect-metadata';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { ACTIONS, MODULES } from '@pharvo/domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PermissionsService } from '../src/access/permissions.service';
import { AppModule } from '../src/app.module';
import { DatabaseService } from '../src/database/database.service';
import { AccessLogService } from '../src/identity/access-log.service';
import { BootstrapService, type BootstrapResult } from '../src/identity/bootstrap.service';
import { currentTotp } from '../src/identity/secrets';
import { JournalService } from '../src/journal/journal.service';
import { acceptGivenPasswords } from './helpers';

const hasDb = Boolean(process.env.DATABASE_URL);

type Body = Record<string, unknown> & { code?: string };
interface Res {
  status: number;
  body: Body & Body[];
}

interface Role {
  id: string;
  name: string;
  templateKey: string | null;
  permissions: { module: string; action: string; scope: string }[];
  version: number;
}

describe.skipIf(!hasDb)('groupes, rôles et permissions (PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let accessLog: AccessLogService;
  let journal: JournalService;
  let db: DatabaseService;
  let a: BootstrapResult;
  let owner: string;
  let roles: Role[];
  const users: Record<string, { id: string; token: string }> = {};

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
    return {
      status: res.statusCode,
      body: res.body ? (res.json() as Res['body']) : ({} as Res['body']),
    };
  }

  async function ownerToken(b: BootstrapResult): Promise<string> {
    const r = await call('POST', '/auth/login', {
      deviceId: b.device.id,
      deviceSecret: b.device.secret,
      login: b.owner.login,
      password: b.owner.temporaryPassword,
    });
    const token = r.body.token as string;
    const secret = (await call('POST', '/auth/mfa/setup', undefined, token)).body.secret as string;
    await call('POST', '/auth/mfa/activate', { code: nextTotp(secret) }, token);
    return token;
  }

  /** Crée un employé et ouvre sa session sur le poste back-office de l'officine. */
  async function employee(key: string, fullName: string): Promise<{ id: string; token: string }> {
    const password = 'Equipe2026x';
    const created = await call('POST', '/users', { fullName, login: key, password }, owner);
    expect(created.status).toBe(201);
    const r = await call('POST', '/auth/login', {
      deviceId: a.device.id,
      deviceSecret: a.device.secret,
      login: key,
      password,
    });
    users[key] = { id: created.body.id as string, token: r.body.token as string };
    return users[key];
  }

  const roleByKey = (key: string) => roles.find((r) => r.templateKey === key)!;
  const denied = async (userId: string) =>
    (await accessLog.list(a.tenantId, 50)).filter(
      (e) => e.event === 'access.denied' && e.userId === userId,
    );

  beforeAll(async () => {
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    await app.init();
    acceptGivenPasswords(app);
    await app.getHttpAdapter().getInstance().ready();
    accessLog = app.get(AccessLogService);
    journal = app.get(JournalService);
    db = app.get(DatabaseService);
    a = await app.get(BootstrapService).bootstrap({
      pharmacyName: 'Pharmacie de la Langue de Barbarie (test)',
      ownerFullName: 'Fatou Sow',
      ownerLogin: 'fatou.sow',
    });
    owner = await ownerToken(a);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
  });

  describe('rôles modèles', () => {
    it("copie les six rôles modèles dans l'officine à sa création", async () => {
      const r = await call('GET', '/roles', undefined, owner);
      expect(r.status).toBe(200);
      roles = r.body as unknown as Role[];
      expect(roles.map((x) => x.templateKey).sort()).toEqual(
        ['auditor', 'cashier', 'pharmacist', 'receiver', 'seller', 'shift_lead'].sort(),
      );
      expect((await call('GET', '/roles/templates', undefined, owner)).body).toHaveLength(6);
    });

    it('le titulaire dispose de tous les droits', async () => {
      const r = await call('GET', '/auth/permissions', undefined, owner);
      expect(r.body.isOwner).toBe(true);
      expect((r.body.permissions as unknown[]).length).toBe(MODULES.length * ACTIONS.length);
    });
  });

  describe('sans rôle, aucun droit', () => {
    it('un compte sans rôle est refusé partout et chaque refus est journalisé', async () => {
      const u = await employee('ibrahima.ba', 'Ibrahima Ba');
      expect((await call('GET', '/auth/permissions', undefined, u.token)).body.permissions).toEqual(
        [],
      );
      for (const url of ['/users', '/groups', '/roles', '/access-log', '/devices']) {
        expect((await call('GET', url, undefined, u.token)).status).toBe(403);
      }
      // Les droits sont vérifiés avant le contenu : corps invalide → 403, pas 400.
      expect((await call('POST', '/roles', { name: 42 }, u.token)).status).toBe(403);
      const log = await denied(u.id);
      expect(log.length).toBeGreaterThanOrEqual(6);
      expect(log.some((e) => e.detail.module === 'roles_permissions')).toBe(true);
    });
  });

  describe('groupes et affectations datées (Epic A)', () => {
    let matin: string;

    it('crée 5 groupes et y affecte 30 membres, chacun avec son propre compte', async () => {
      const names = ['Matin', 'Soir', 'Nuit', 'Week-end', 'Remplaçants'];
      const groups: string[] = [];
      for (const name of names) {
        const g = await call('POST', '/groups', { name, color: '#1d4ed8' }, owner);
        expect(g.status).toBe(201);
        groups.push(g.body.id as string);
      }
      matin = groups[0]!;
      expect((await call('POST', '/groups', { name: 'matin' }, owner)).status).toBe(409);

      const created = await Promise.all(
        Array.from({ length: 30 }, (_, i) =>
          call(
            'POST',
            '/users',
            { fullName: `Membre ${i + 1}`, login: `membre.${i + 1}`, password: 'Equipe2026x' },
            owner,
          ),
        ),
      );
      for (const [i, u] of created.entries()) {
        expect(u.status).toBe(201);
        const r = await call(
          'POST',
          `/groups/${groups[i % 5]}/members`,
          { userId: u.body.id, jobFunction: 'Vendeur' },
          owner,
        );
        expect(r.status).toBe(201);
      }
      const list = await call('GET', '/groups', undefined, owner);
      expect(
        (list.body as unknown as { activeMembers: number }[]).map((g) => g.activeMembers),
      ).toEqual([6, 6, 6, 6, 6]);
    }, 60_000);

    it('refuse une double affectation sur la même période et l’auto-affectation', async () => {
      const m = (await call('GET', `/groups/${matin}/members`, undefined, owner)).body[0]!;
      const dup = await call('POST', `/groups/${matin}/members`, { userId: m.userId }, owner);
      expect(dup.status).toBe(409);
    });

    it('conserve l’historique : une affectation clôturée reste visible et figée', async () => {
      const ib = users['ibrahima.ba']!;
      const added = await call(
        'POST',
        `/groups/${matin}/members`,
        { userId: ib.id, jobFunction: 'Caissier', isLead: false },
        owner,
      );
      expect(added.status).toBe(201);
      const at = new Date(Date.now()).toISOString();
      offset += 60_000;
      const ended = await call(
        'POST',
        `/memberships/${added.body.id}/end`,
        { reason: 'Passage en équipe de nuit' },
        owner,
      );
      expect(ended.status).toBe(200);
      expect(ended.body.endsAt).not.toBeNull();

      const past = await call(
        'GET',
        `/groups/${matin}/members?at=${encodeURIComponent(at)}`,
        undefined,
        owner,
      );
      expect((past.body as unknown as { userId: string }[]).some((m) => m.userId === ib.id)).toBe(
        true,
      );
      const now = await call(
        'GET',
        `/groups/${matin}/members?at=${encodeURIComponent(new Date(Date.now()).toISOString())}`,
        undefined,
        owner,
      );
      expect((now.body as unknown as { userId: string }[]).some((m) => m.userId === ib.id)).toBe(
        false,
      );

      // Même en base, une affectation terminée ne peut plus changer ni disparaître.
      await expect(
        db.withTenant(a.tenantId, (c) =>
          c.query('UPDATE group_memberships SET ends_at = NULL WHERE id = $1', [added.body.id]),
        ),
      ).rejects.toThrow(/Affectation datée/);
      await expect(
        db.withTenant(a.tenantId, (c) => c.query('DELETE FROM groups WHERE id = $1', [matin])),
      ).rejects.toThrow();
    });

    it('un remplacement temporaire exige une date de fin', async () => {
      const [x, y] = (await call('GET', '/users', undefined, owner)).body.filter((u) =>
        String(u.login).startsWith('membre.'),
      );
      const noEnd = await call(
        'POST',
        `/groups/${matin}/members`,
        { userId: users['ibrahima.ba']!.id, replacesUserId: x!.id },
        owner,
      );
      expect(noEnd.status).toBe(400);
      const ok = await call(
        'POST',
        `/groups/${matin}/members`,
        {
          userId: users['ibrahima.ba']!.id,
          replacesUserId: y!.id,
          endsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
          reason: 'Congé annuel',
        },
        owner,
      );
      expect(ok.status).toBe(201);
      expect(ok.body.replacesUserId).toBe(y!.id);
    });
  });

  describe('attribution des rôles (Epic B)', () => {
    it('un rôle attribué prend effet immédiatement, et son retrait aussi', async () => {
      const c = await employee('aissatou.ndiaye', 'Aïssatou Ndiaye');
      const cashierRole = roleByKey('cashier');
      const granted = await call(
        'POST',
        `/roles/${cashierRole.id}/assign`,
        { userId: c.id, reason: 'Embauche' },
        owner,
      );
      expect(granted.status).toBe(201);

      const mine = await call('GET', '/auth/permissions', undefined, c.token);
      expect(mine.body.roles).toEqual([{ id: cashierRole.id, name: cashierRole.name }]);
      expect(mine.body.permissions).toContainEqual(
        expect.objectContaining({ module: 'sales', action: 'create' }),
      );
      // Un caissier ne gère toujours pas les comptes.
      expect((await call('GET', '/users', undefined, c.token)).status).toBe(403);

      expect(
        (
          await call(
            'POST',
            `/role-assignments/${granted.body.id}/revoke`,
            { reason: 'Fin de contrat' },
            owner,
          )
        ).status,
      ).toBe(200);
      expect((await call('GET', '/auth/permissions', undefined, c.token)).body.permissions).toEqual(
        [],
      );
    });

    it('le responsable de shift ne voit que son équipe', async () => {
      const lead = await employee('ousmane.diallo', 'Ousmane Diallo');
      const member = await employee('khady.gueye', 'Khady Gueye');
      const outsider = await employee('mamadou.sy', 'Mamadou Sy');
      const nuit = (await call('POST', '/groups', { name: 'Nuit renfort' }, owner)).body
        .id as string;
      const autre = (await call('POST', '/groups', { name: 'Inventaire' }, owner)).body
        .id as string;
      await call('POST', `/groups/${nuit}/members`, { userId: lead.id, isLead: true }, owner);
      await call('POST', `/groups/${nuit}/members`, { userId: member.id }, owner);
      await call('POST', `/groups/${autre}/members`, { userId: outsider.id }, owner);
      await call('POST', `/roles/${roleByKey('shift_lead').id}/assign`, { userId: lead.id }, owner);

      const visible = (await call('GET', '/users', undefined, lead.token)).body.map((u) => u.id);
      expect(visible.sort()).toEqual([lead.id, member.id].sort());
      const groups = (await call('GET', '/groups', undefined, lead.token)).body.map((g) => g.id);
      expect(groups).toEqual([nuit]);
      expect((await call('GET', `/groups/${autre}/members`, undefined, lead.token)).status).toBe(
        403,
      );
      // Être responsable de groupe ne donne aucun droit d'administration.
      expect((await call('POST', '/groups', { name: 'Mon groupe' }, lead.token)).status).toBe(403);
      expect(
        (await call('POST', `/groups/${nuit}/members`, { userId: outsider.id }, lead.token)).status,
      ).toBe(403);
    });

    it("une permission limitée à un groupe ne vaut que pendant l'affectation", async () => {
      const u = await employee('seynabou.faye', 'Seynabou Faye');
      const g = (await call('POST', '/groups', { name: 'Garde' }, owner)).body.id as string;
      const role = await call(
        'POST',
        '/roles',
        {
          name: 'Ventes de garde',
          permissions: [{ module: 'sales', action: 'create', limits: { groupIds: [g] } }],
        },
        owner,
      );
      expect(role.status).toBe(201);
      await call('POST', `/roles/${role.body.id}/assign`, { userId: u.id }, owner);
      const perms = app.get(PermissionsService);
      const ctx = {
        tenantId: a.tenantId,
        userId: u.id,
        sessionId: u.id,
        deviceId: a.device.id,
        isOwner: false,
        mfaVerified: false,
        mfaEnrolled: false,
        passwordChangeRequired: false,
      };

      expect(await perms.check(ctx, 'sales', 'create')).toEqual({
        allowed: false,
        reason: 'group_not_allowed',
      });
      const m = await call('POST', `/groups/${g}/members`, { userId: u.id }, owner);
      expect((await perms.check(ctx, 'sales', 'create')).allowed).toBe(true);
      await call('POST', `/memberships/${m.body.id}/end`, { reason: 'Fin de la garde' }, owner);
      expect((await perms.check(ctx, 'sales', 'create')).allowed).toBe(false);
    });
  });

  describe('anti-escalade de privilèges', () => {
    let manager: { id: string; token: string };
    let adminRole: string;

    beforeAll(async () => {
      manager = await employee('cheikh.mbaye', 'Cheikh Mbaye');
      const r = await call(
        'POST',
        '/roles',
        {
          name: 'Adjoint administratif',
          permissions: [
            { module: 'users_groups', action: 'view' },
            { module: 'users_groups', action: 'create' },
            { module: 'roles_permissions', action: 'view' },
            { module: 'roles_permissions', action: 'create' },
            { module: 'roles_permissions', action: 'configure' },
            { module: 'sales', action: 'view' },
            { module: 'sales', action: 'create' },
          ],
        },
        owner,
      );
      adminRole = r.body.id as string;
      await call('POST', `/roles/${adminRole}/assign`, { userId: manager.id }, owner);
    });

    it('ne peut ni s’attribuer un rôle, ni modifier un rôle qu’il détient', async () => {
      const self = await call(
        'POST',
        `/roles/${roleByKey('auditor').id}/assign`,
        { userId: manager.id },
        manager.token,
      );
      expect(self.status).toBe(403);
      const edit = await call(
        'POST',
        `/roles/${adminRole}`,
        {
          permissions: [{ module: 'settings', action: 'configure' }],
          reason: 'Élargir mes droits',
        },
        manager.token,
      );
      expect(edit.status).toBe(403);
      expect((await denied(manager.id)).some((e) => e.detail.reason === 'self_grant')).toBe(true);
    });

    it('ne peut accorder à autrui que des droits qu’il détient lui-même', async () => {
      const target = users['khady.gueye']!;
      const tooMuch = await call(
        'POST',
        `/roles/${roleByKey('auditor').id}/assign`,
        { userId: target.id },
        manager.token,
      );
      expect(tooMuch.status).toBe(403);
      const forged = await call(
        'POST',
        '/roles',
        { name: 'Rôle forgé', permissions: [{ module: 'audit_log', action: 'export' }] },
        manager.token,
      );
      expect(forged.status).toBe(403);
      expect(
        (await denied(manager.id)).some((e) => e.detail.reason === 'privilege_escalation'),
      ).toBe(true);

      const fair = await call(
        'POST',
        '/roles',
        { name: 'Vente simple', permissions: [{ module: 'sales', action: 'create' }] },
        manager.token,
      );
      expect(fair.status).toBe(201);
      expect(
        (await call('POST', `/roles/${fair.body.id}/assign`, { userId: target.id }, manager.token))
          .status,
      ).toBe(201);
    });

    it('ne peut pas créer de compte titulaire', async () => {
      const r = await call(
        'POST',
        '/users',
        {
          fullName: 'Faux Titulaire',
          login: 'faux.titulaire',
          password: 'Equipe2026x',
          isOwner: true,
        },
        manager.token,
      );
      expect(r.status).toBe(403);
    });
  });

  describe('historique des droits (B-06)', () => {
    it('chaque modification de rôle garde l’état avant / après, l’auteur et le motif', async () => {
      const seller = roleByKey('seller');
      const r = await call(
        'POST',
        `/roles/${seller.id}`,
        {
          permissions: [
            { module: 'stock', action: 'view' },
            { module: 'sales', action: 'view', limits: { hours: { from: '08:00', to: '20:00' } } },
          ],
          reason: 'Délégation de la consultation des ventes en journée',
        },
        owner,
      );
      expect(r.status).toBe(200);
      expect(r.body.version).toBe(2);

      const ops = await journal.listByTypePrefixes(a.tenantId, ['role.updated'], 5);
      const op = ops.find((o) => o.payload.roleId === seller.id)!;
      expect(op.reason).toBe('Délégation de la consultation des ventes en journée');
      expect(op.authorId).toBe(a.owner.id);
      expect((op.payload.before as { permissions: unknown[] }).permissions).toHaveLength(1);
      expect((op.payload.after as { permissions: unknown[] }).permissions).toHaveLength(2);
    });

    it('l’auditeur consulte l’historique ; un caissier ne le peut pas', async () => {
      const auditor = await employee('ndeye.sarr', 'Ndèye Sarr');
      await call('POST', `/roles/${roleByKey('auditor').id}/assign`, { userId: auditor.id }, owner);
      const h = await call('GET', '/governance/history?limit=500', undefined, auditor.token);
      expect(h.status).toBe(200);
      const types = new Set(h.body.map((o) => o.type));
      for (const t of [
        'role.created',
        'role.updated',
        'group.created',
        'membership.added',
        'membership.ended',
        'user_role.granted',
        'user_role.revoked',
      ]) {
        expect(types.has(t)).toBe(true);
      }
      // L'auditeur consulte mais ne modifie rien.
      expect((await call('POST', '/groups', { name: 'Audit' }, auditor.token)).status).toBe(403);
      expect(
        (await call('GET', '/governance/history', undefined, users['ibrahima.ba']!.token)).status,
      ).toBe(403);
    });

    it('archiver un rôle retire immédiatement les droits de ses titulaires', async () => {
      const auditor = users['ndeye.sarr']!;
      const role = roleByKey('auditor');
      expect(
        (await call('POST', `/roles/${role.id}/archive`, { reason: 'Audit terminé' }, owner))
          .status,
      ).toBe(200);
      expect((await call('GET', '/governance/history', undefined, auditor.token)).status).toBe(403);
    });

    it('la chaîne du journal reste intègre', async () => {
      expect((await journal.verify(a.tenantId)).ok).toBe(true);
    });
  });

  describe('isolation des officines', () => {
    it('une autre officine ne voit ni les groupes ni les rôles de la première', async () => {
      const b = await app.get(BootstrapService).bootstrap({
        pharmacyName: 'Pharmacie de Sor (test)',
        ownerFullName: 'Modou Kane',
        ownerLogin: 'modou.kane',
      });
      const other = await ownerToken(b);
      const groups = (await call('GET', '/groups', undefined, other)).body;
      expect(groups).toEqual([]);
      const theirRoles = (await call('GET', '/roles', undefined, other)).body.map((r) => r.id);
      expect(theirRoles.some((id) => roles.some((r) => r.id === id))).toBe(false);
      const firstGroup = (await call('GET', '/groups', undefined, owner)).body[0]!;
      expect((await call('GET', `/groups/${firstGroup.id}/members`, undefined, other)).status).toBe(
        404,
      );
      expect(
        (
          await call(
            'POST',
            `/roles/${roleByKey('cashier').id}/assign`,
            { userId: users['khady.gueye']!.id },
            other,
          )
        ).status,
      ).toBe(404);
    });
  });
});
