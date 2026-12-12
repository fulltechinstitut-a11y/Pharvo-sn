import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  decryptSecret,
  encryptSecret,
  randomToken,
  safeEqualHex,
  sha256Hex,
} from '../common/crypto';
import { ACCESS_LABELS, subscriptionAccess, type SubscriptionStatus } from '@pharvo/domain';
import {
  AccountLockedError,
  SubscriptionInactiveError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { JournalService } from '../journal/journal.service';
import { AccessLogService } from './access-log.service';
import { DevicesService, type DeviceKind, type DeviceView } from './devices.service';
import {
  LOCK_DURATION_MS,
  MAX_FAILED_ATTEMPTS,
  MFA_PENDING_TTL_MS,
  SESSION_IDLE_MS,
  SESSION_TTL_MS,
  type AuthContext,
  type LoginResult,
  type MfaState,
  type RequestMeta,
} from './auth.types';
import { governanceOp } from './governance';
import {
  assertPasswordPolicy,
  hashSecret,
  newTotpSecret,
  totpUri,
  verifySecret,
  verifyTotp,
} from './secrets';

interface DeviceRecord {
  id: string;
  tenantId: string;
  kind: 'pos' | 'backoffice';
  status: string;
  secretHash: string;
}

interface UserRecord {
  id: string;
  full_name: string;
  login: string;
  password_hash: string;
  pin_hash: string | null;
  is_owner: boolean;
  status: string;
  mfa_secret_enc: string | null;
  mfa_enabled_at: Date | null;
  mfa_last_step: string | null;
  failed_attempts: number;
  locked_until: Date | null;
  must_change_password: boolean;
}

export interface SessionView {
  id: string;
  userId: string;
  userName: string;
  deviceId: string;
  deviceName: string;
  method: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  current: boolean;
}

type Outcome<T> = { ok: true; value: T } | { ok: false; error: Error };

const INVALID_CREDENTIALS = () =>
  new UnauthorizedError('Identifiants invalides', 'invalid_credentials');

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DatabaseService,
    private readonly accessLog: AccessLogService,
    private readonly journal: JournalService,
    private readonly devices: DevicesService,
  ) {}

  // --- Ajout d'un appareil par le titulaire -----------------------------------------------

  /**
   * Ajoute l'appareil utilisé au moyen du compte du titulaire : son identifiant, son mot de passe
   * et le code de son application d'authentification. Remplace la recopie des codes du poste.
   * Réservé au titulaire dont la double authentification est active : un mot de passe seul ne
   * suffit jamais à faire entrer un nouvel appareil. Pour un appareil de back-office, la session
   * du titulaire est ouverte dans la foulée (code déjà vérifié).
   */
  async enrollDevice(
    input: { login: string; password: string; code: string; deviceName: string; kind: DeviceKind },
    meta: RequestMeta,
  ): Promise<{ device: DeviceView; secret: string; session: LoginResult | null }> {
    const login = input.login.trim().toLowerCase();
    // L'identifiant n'est unique que dans une officine : on cherche les titulaires de toutes les
    // officines, puis le mot de passe départage.
    const candidates = await this.db.withPlatform(async (client) => {
      const { rows } = await client.query<{ tenant_id: string; id: string }>(
        `SELECT tenant_id, id FROM users WHERE login = $1 AND is_owner`,
        [login],
      );
      return rows;
    });
    const matches: { tenantId: string; user: UserRecord }[] = [];
    for (const c of candidates) {
      const user = await this.db.withTenant(c.tenant_id, (client) => this.getUser(client, c.id));
      if (await verifySecret(user.password_hash, input.password)) {
        matches.push({ tenantId: c.tenant_id, user });
      } else {
        await this.db.withTenant(c.tenant_id, async (client) => {
          if (!(user.locked_until && user.locked_until > new Date())) {
            await this.registerFailure(client, user);
          }
          await this.accessLog.recordWith(client, c.tenant_id, {
            event: 'device.enroll_failure',
            userId: user.id,
            ip: meta.ip,
            detail: { login, reason: 'bad_secret' },
          });
        });
      }
    }
    if (!candidates.length) await verifySecret(null, input.password);
    if (matches.length !== 1) throw INVALID_CREDENTIALS();
    const { tenantId, user } = matches[0]!;

    const outcome = await this.db.withTenant(
      tenantId,
      async (
        client,
      ): Promise<Outcome<{ device: DeviceView; secret: string; session: LoginResult | null }>> => {
        const fail = async (reason: string, error: Error) => {
          await this.accessLog.recordWith(client, tenantId, {
            event: 'device.enroll_failure',
            userId: user.id,
            ip: meta.ip,
            detail: { login, reason },
          });
          return { ok: false as const, error };
        };
        if (user.locked_until && user.locked_until > new Date()) {
          return fail(
            'locked',
            new AccountLockedError('Compte verrouillé temporairement après plusieurs échecs'),
          );
        }
        if (user.status !== 'active') return fail(`status_${user.status}`, INVALID_CREDENTIALS());
        if (!user.mfa_enabled_at || !user.mfa_secret_enc) {
          return fail(
            'mfa_not_enrolled',
            new ForbiddenError(
              "Activez d'abord la double authentification depuis votre premier poste, puis recommencez",
            ),
          );
        }
        const lastStep = user.mfa_last_step === null ? null : Number(user.mfa_last_step);
        const step = verifyTotp(decryptSecret(user.mfa_secret_enc), input.code, lastStep);
        if (step === null) {
          await this.registerFailure(client, user);
          return fail(
            'bad_mfa_code',
            new UnauthorizedError('Code de vérification invalide', 'invalid_mfa_code'),
          );
        }
        await client.query(
          'UPDATE users SET failed_attempts = 0, locked_until = NULL, mfa_last_step = $2 WHERE id = $1',
          [user.id, step],
        );
        // Le journal cite l'appareil à l'origine de l'opération : ici, l'appareil ajouté lui-même.
        const newId = randomUUID();
        const created = await this.devices.registerWith(
          client,
          { tenantId, userId: user.id, deviceId: newId },
          input.deviceName,
          input.kind,
          newId,
        );
        let session: LoginResult | null = null;
        let sessionId: string | null = null;
        if (input.kind === 'backoffice') {
          const token = randomToken();
          const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
          const { rows } = await client.query<{ id: string }>(
            `INSERT INTO auth_sessions (tenant_id, user_id, device_id, token_hash, method, mfa_verified, expires_at)
             VALUES ($1, $2, $3, $4, 'password', true, $5) RETURNING id`,
            [tenantId, user.id, created.device.id, sha256Hex(token), expiresAt],
          );
          sessionId = rows[0]!.id;
          session = {
            token,
            expiresAt: expiresAt.toISOString(),
            mfa: 'none',
            user: { id: user.id, fullName: user.full_name, login: user.login, isOwner: true },
          };
        }
        await this.accessLog.recordWith(client, tenantId, {
          event: 'device.enrolled',
          userId: user.id,
          deviceId: created.device.id,
          sessionId,
          ip: meta.ip,
          detail: { kind: input.kind, name: created.device.name },
        });
        return { ok: true, value: { ...created, session } };
      },
    );
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  }

  // --- Connexion --------------------------------------------------------------------------

  loginWithPassword(
    input: { deviceId: string; deviceSecret: string; login: string; password: string },
    meta: RequestMeta,
  ): Promise<LoginResult> {
    return this.login(
      'password',
      input.deviceId,
      input.deviceSecret,
      input.login,
      input.password,
      meta,
    );
  }

  /** Connexion rapide par PIN, réservée aux postes de caisse et aux comptes sans MFA. */
  loginWithPin(
    input: { deviceId: string; deviceSecret: string; login: string; pin: string },
    meta: RequestMeta,
  ): Promise<LoginResult> {
    return this.login('pin', input.deviceId, input.deviceSecret, input.login, input.pin, meta);
  }

  private async login(
    method: 'password' | 'pin',
    deviceId: string,
    deviceSecret: string,
    login: string,
    secret: string,
    meta: RequestMeta,
  ): Promise<LoginResult> {
    const device = await this.resolveDevice(deviceId);
    if (
      !device ||
      device.status !== 'active' ||
      !safeEqualHex(device.secretHash, sha256Hex(deviceSecret))
    ) {
      if (device) {
        await this.accessLog.record(device.tenantId, {
          event: 'login.device_refused',
          deviceId,
          ip: meta.ip,
          detail: { login, method, deviceStatus: device.status },
        });
      }
      throw new UnauthorizedError('Poste non autorisé', 'device_not_authorized');
    }

    const outcome = await this.db.withTenant(
      device.tenantId,
      async (client): Promise<Outcome<LoginResult>> => {
        const user = await this.findUserByLogin(client, login);
        const fail = async (reason: string, error: Error = INVALID_CREDENTIALS()) => {
          await this.accessLog.recordWith(client, device.tenantId, {
            event: 'login.failure',
            userId: user?.id ?? null,
            deviceId,
            ip: meta.ip,
            detail: { login, method, reason },
          });
          return { ok: false as const, error };
        };

        if (user?.locked_until && user.locked_until > new Date()) {
          return fail(
            'locked',
            new AccountLockedError('Compte verrouillé temporairement après plusieurs échecs'),
          );
        }
        const storedHash =
          method === 'password' ? (user?.password_hash ?? null) : (user?.pin_hash ?? null);
        const valid = await verifySecret(storedHash, secret);
        if (!user || !valid) {
          if (user) await this.registerFailure(client, user);
          return fail(user ? 'bad_secret' : 'unknown_login');
        }
        if (user.status !== 'active') return fail(`status_${user.status}`);
        const blocked = await subscriptionBlock(client);
        if (blocked) return fail('subscription_inactive', blocked);
        if (method === 'pin' && user.is_owner) {
          return fail(
            'pin_not_allowed_for_owner',
            new ForbiddenError(
              'Le titulaire se connecte par mot de passe et double authentification',
            ),
          );
        }
        if (method === 'pin' && device.kind !== 'pos') {
          return fail(
            'pin_not_allowed_on_device',
            new ForbiddenError('Connexion par PIN réservée aux postes de caisse'),
          );
        }

        await client.query(
          'UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = $1',
          [user.id],
        );
        const mfa: MfaState = !user.is_owner
          ? 'none'
          : user.mfa_enabled_at
            ? 'required'
            : 'enrollment_required';
        const token = randomToken();
        const expiresAt = new Date(
          Date.now() + (mfa === 'none' ? SESSION_TTL_MS : MFA_PENDING_TTL_MS),
        );
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO auth_sessions (tenant_id, user_id, device_id, token_hash, method, mfa_verified, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [device.tenantId, user.id, deviceId, sha256Hex(token), method, mfa === 'none', expiresAt],
        );
        await this.accessLog.recordWith(client, device.tenantId, {
          event: 'login.success',
          userId: user.id,
          deviceId,
          sessionId: rows[0]!.id,
          ip: meta.ip,
          detail: { method, mfa },
        });
        return {
          ok: true,
          value: {
            token,
            expiresAt: expiresAt.toISOString(),
            mfa,
            user: {
              id: user.id,
              fullName: user.full_name,
              login: user.login,
              isOwner: user.is_owner,
            },
          },
        };
      },
    );
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  }

  /**
   * Co-signature au comptoir (ex. pharmacien qui valide un médicament sur ordonnance) :
   * vérifie l'identifiant et le mot de passe ou le PIN d'un autre compte, sans ouvrir de session.
   * Les échecs comptent pour le verrouillage du compte, comme une connexion.
   * À appeler dans la transaction de l'opération ; l'appelant journalise l'échec.
   */
  async verifyCosignerWith(
    client: PoolClient,
    login: string,
    secret: string,
  ): Promise<{ ok: true; userId: string; isOwner: boolean } | { ok: false; reason: string }> {
    const user = await this.findUserByLogin(client, login);
    if (!user) return { ok: false, reason: 'unknown_login' };
    if (user.locked_until && user.locked_until > new Date()) return { ok: false, reason: 'locked' };
    const valid =
      (await verifySecret(user.password_hash, secret)) ||
      (!user.is_owner && (await verifySecret(user.pin_hash, secret)));
    if (!valid) {
      await this.registerFailure(client, user);
      return { ok: false, reason: 'bad_secret' };
    }
    if (user.status !== 'active') return { ok: false, reason: `status_${user.status}` };
    await client.query('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = $1', [
      user.id,
    ]);
    return { ok: true, userId: user.id, isOwner: user.is_owner };
  }

  private async registerFailure(client: PoolClient, user: UserRecord): Promise<void> {
    const attempts = user.failed_attempts + 1;
    if (attempts >= MAX_FAILED_ATTEMPTS) {
      await client.query('UPDATE users SET failed_attempts = 0, locked_until = $2 WHERE id = $1', [
        user.id,
        new Date(Date.now() + LOCK_DURATION_MS),
      ]);
    } else {
      await client.query('UPDATE users SET failed_attempts = $2 WHERE id = $1', [
        user.id,
        attempts,
      ]);
    }
  }

  // --- Vérification de chaque requête ------------------------------------------------------

  /**
   * Valide un jeton de session. Contrôlé en base à chaque requête : une suspension,
   * une révocation de poste ou de session prend effet immédiatement (PRD A-02 : < 60 s).
   */
  async authenticate(token: string): Promise<AuthContext> {
    const tokenHash = sha256Hex(token);
    const located = await this.db.withPlatform(async (client) => {
      const { rows } = await client.query<{ id: string; tenant_id: string }>(
        'SELECT id, tenant_id FROM auth_sessions WHERE token_hash = $1',
        [tokenHash],
      );
      return rows[0] ?? null;
    });
    if (!located) throw new UnauthorizedError('Session invalide', 'invalid_session');

    const outcome = await this.db.withTenant(
      located.tenant_id,
      async (client): Promise<Outcome<AuthContext>> => {
        const { rows } = await client.query<{
          user_id: string;
          device_id: string;
          mfa_verified: boolean;
          last_seen_at: Date;
          expires_at: Date;
          revoked_at: Date | null;
          user_status: string;
          is_owner: boolean;
          mfa_enabled_at: Date | null;
          device_status: string;
        }>(
          `SELECT s.user_id, s.device_id, s.mfa_verified, s.last_seen_at, s.expires_at, s.revoked_at,
                u.status AS user_status, u.is_owner, u.mfa_enabled_at, d.status AS device_status
         FROM auth_sessions s
         JOIN users u ON u.id = s.user_id
         JOIN devices d ON d.id = s.device_id
         WHERE s.id = $1`,
          [located.id],
        );
        const s = rows[0];
        const now = Date.now();
        if (!s || s.revoked_at)
          return { ok: false, error: new UnauthorizedError('Session révoquée', 'session_revoked') };

        let revokeReason: string | null = null;
        if (s.user_status !== 'active') revokeReason = `user_${s.user_status}`;
        else if (s.device_status !== 'active') revokeReason = 'device_revoked';
        else if (s.expires_at.getTime() <= now) revokeReason = 'expired';
        else if (now - s.last_seen_at.getTime() > SESSION_IDLE_MS) revokeReason = 'idle_timeout';
        if (revokeReason) {
          await client.query(
            'UPDATE auth_sessions SET revoked_at = now(), revoked_reason = $2 WHERE id = $1',
            [located.id, revokeReason],
          );
          return {
            ok: false,
            error: new UnauthorizedError('Session expirée ou révoquée', 'session_revoked'),
          };
        }
        const blocked = await subscriptionBlock(client);
        if (blocked) return { ok: false, error: blocked };
        if (now - s.last_seen_at.getTime() > 60_000) {
          await client.query('UPDATE auth_sessions SET last_seen_at = now() WHERE id = $1', [
            located.id,
          ]);
        }
        return {
          ok: true,
          value: {
            tenantId: located.tenant_id,
            userId: s.user_id,
            sessionId: located.id,
            deviceId: s.device_id,
            isOwner: s.is_owner,
            mfaVerified: s.mfa_verified,
            mfaEnrolled: s.mfa_enabled_at !== null,
          },
        };
      },
    );
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  }

  // --- Double authentification (TOTP) ------------------------------------------------------

  /** Prépare l'enrôlement MFA : secret à saisir dans une application d'authentification. */
  async setupMfa(auth: AuthContext): Promise<{ secret: string; otpauthUri: string }> {
    if (auth.mfaEnrolled) throw new ConflictError('Double authentification déjà activée');
    return this.db.withTenant(auth.tenantId, async (client) => {
      const user = await this.getUser(client, auth.userId);
      const secret = newTotpSecret();
      await client.query('UPDATE users SET mfa_secret_enc = $2 WHERE id = $1', [
        user.id,
        encryptSecret(secret),
      ]);
      await this.accessLog.recordWith(client, auth.tenantId, {
        event: 'mfa.setup',
        userId: user.id,
        deviceId: auth.deviceId,
        sessionId: auth.sessionId,
      });
      return { secret, otpauthUri: totpUri(secret, user.login) };
    });
  }

  /** Active la MFA avec un premier code valide ; la session courante devient vérifiée. */
  async activateMfa(auth: AuthContext, code: string, meta: RequestMeta): Promise<void> {
    if (auth.mfaEnrolled) throw new ConflictError('Double authentification déjà activée');
    await this.checkTotp(auth, code, meta, async (client, step) => {
      await client.query(
        'UPDATE users SET mfa_enabled_at = now(), mfa_last_step = $2 WHERE id = $1',
        [auth.userId, step],
      );
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'user.mfa_enabled', { userId: auth.userId }),
      );
    });
  }

  async verifyMfa(auth: AuthContext, code: string, meta: RequestMeta): Promise<void> {
    if (!auth.mfaEnrolled)
      throw new ValidationError("La double authentification n'est pas encore activée");
    await this.checkTotp(auth, code, meta, async (client, step) => {
      await client.query('UPDATE users SET mfa_last_step = $2 WHERE id = $1', [auth.userId, step]);
    });
  }

  private async checkTotp(
    auth: AuthContext,
    code: string,
    meta: RequestMeta,
    onSuccess: (client: PoolClient, step: number) => Promise<void>,
  ): Promise<void> {
    const outcome = await this.db.withTenant(
      auth.tenantId,
      async (client): Promise<Outcome<void>> => {
        const user = await this.getUser(client, auth.userId);
        if (!user.mfa_secret_enc)
          return { ok: false, error: new ValidationError('Aucun secret MFA à vérifier') };
        const lastStep = user.mfa_last_step === null ? null : Number(user.mfa_last_step);
        const step = verifyTotp(decryptSecret(user.mfa_secret_enc), code, lastStep);
        const base = {
          userId: auth.userId,
          deviceId: auth.deviceId,
          sessionId: auth.sessionId,
          ip: meta.ip,
        };
        if (step === null) {
          await this.registerFailure(client, user);
          await this.accessLog.recordWith(client, auth.tenantId, { ...base, event: 'mfa.failure' });
          return {
            ok: false,
            error: new UnauthorizedError('Code de vérification invalide', 'invalid_mfa_code'),
          };
        }
        await onSuccess(client, step);
        await client.query(
          'UPDATE auth_sessions SET mfa_verified = true, expires_at = $2 WHERE id = $1',
          [auth.sessionId, new Date(Date.now() + SESSION_TTL_MS)],
        );
        await client.query('UPDATE users SET failed_attempts = 0 WHERE id = $1', [auth.userId]);
        await this.accessLog.recordWith(client, auth.tenantId, { ...base, event: 'mfa.success' });
        return { ok: true, value: undefined };
      },
    );
    if (!outcome.ok) throw outcome.error;
  }

  // --- Session courante ---------------------------------------------------------------------

  async me(auth: AuthContext): Promise<
    LoginResult['user'] & {
      mfaEnrolled: boolean;
      mfaVerified: boolean;
      mustChangePassword: boolean;
    }
  > {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const u = await this.getUser(client, auth.userId);
      return {
        id: u.id,
        fullName: u.full_name,
        login: u.login,
        isOwner: u.is_owner,
        mfaEnrolled: auth.mfaEnrolled,
        mfaVerified: auth.mfaVerified,
        mustChangePassword: u.must_change_password,
      };
    });
  }

  async logout(auth: AuthContext, meta: RequestMeta): Promise<void> {
    await this.db.withTenant(auth.tenantId, async (client) => {
      await client.query(
        "UPDATE auth_sessions SET revoked_at = now(), revoked_reason = 'logout' WHERE id = $1 AND revoked_at IS NULL",
        [auth.sessionId],
      );
      await this.accessLog.recordWith(client, auth.tenantId, {
        event: 'logout',
        userId: auth.userId,
        deviceId: auth.deviceId,
        sessionId: auth.sessionId,
        ip: meta.ip,
      });
    });
  }

  /** Changement de son propre mot de passe : les autres sessions sont révoquées. */
  async changePassword(
    auth: AuthContext,
    current: string,
    next: string,
    meta: RequestMeta,
  ): Promise<void> {
    assertPasswordPolicy(next);
    if (next === current) {
      throw new ValidationError('Le nouveau mot de passe doit être différent de l’ancien');
    }
    const newHash = await hashSecret(next);
    const outcome = await this.db.withTenant(
      auth.tenantId,
      async (client): Promise<Outcome<void>> => {
        const user = await this.getUser(client, auth.userId);
        if (!(await verifySecret(user.password_hash, current))) {
          await this.registerFailure(client, user);
          await this.accessLog.recordWith(client, auth.tenantId, {
            event: 'password.change_failure',
            userId: auth.userId,
            sessionId: auth.sessionId,
            ip: meta.ip,
          });
          return { ok: false, error: INVALID_CREDENTIALS() };
        }
        await client.query(
          'UPDATE users SET password_hash = $2, must_change_password = false WHERE id = $1',
          [auth.userId, newHash],
        );
        await client.query(
          `UPDATE auth_sessions SET revoked_at = now(), revoked_reason = 'password_changed'
         WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`,
          [auth.userId, auth.sessionId],
        );
        await this.accessLog.recordWith(client, auth.tenantId, {
          event: 'password.changed',
          userId: auth.userId,
          sessionId: auth.sessionId,
          ip: meta.ip,
        });
        return { ok: true, value: undefined };
      },
    );
    if (!outcome.ok) throw outcome.error;
  }

  // --- Sessions ouvertes (PRD A-12) ---------------------------------------------------------

  async listSessions(auth: AuthContext): Promise<SessionView[]> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<{
        id: string;
        user_id: string;
        full_name: string;
        device_id: string;
        device_name: string;
        method: string;
        created_at: Date;
        last_seen_at: Date;
        expires_at: Date;
      }>(
        `SELECT s.id, s.user_id, u.full_name, s.device_id, d.name AS device_name, s.method,
                s.created_at, s.last_seen_at, s.expires_at
         FROM auth_sessions s
         JOIN users u ON u.id = s.user_id
         JOIN devices d ON d.id = s.device_id
         WHERE s.revoked_at IS NULL AND s.expires_at > now() AND ($1 OR s.user_id = $2)
         ORDER BY s.last_seen_at DESC`,
        [auth.isOwner, auth.userId],
      );
      return rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        userName: r.full_name,
        deviceId: r.device_id,
        deviceName: r.device_name,
        method: r.method,
        createdAt: r.created_at.toISOString(),
        lastSeenAt: r.last_seen_at.toISOString(),
        expiresAt: r.expires_at.toISOString(),
        current: r.id === auth.sessionId,
      }));
    });
  }

  /** Le titulaire révoque n'importe quelle session ; un employé, seulement les siennes. */
  async revokeSession(auth: AuthContext, sessionId: string, meta: RequestMeta): Promise<void> {
    const outcome = await this.db.withTenant(
      auth.tenantId,
      async (client): Promise<Outcome<void>> => {
        const { rows } = await client.query<{ user_id: string }>(
          'SELECT user_id FROM auth_sessions WHERE id = $1 AND revoked_at IS NULL',
          [sessionId],
        );
        const target = rows[0];
        if (!target || (!auth.isOwner && target.user_id !== auth.userId)) {
          return { ok: false, error: new NotFoundError('Session introuvable') };
        }
        await client.query(
          "UPDATE auth_sessions SET revoked_at = now(), revoked_reason = 'revoked_by_user' WHERE id = $1",
          [sessionId],
        );
        await this.accessLog.recordWith(client, auth.tenantId, {
          event: 'session.revoked',
          userId: auth.userId,
          deviceId: auth.deviceId,
          sessionId,
          ip: meta.ip,
          detail: { targetUserId: target.user_id },
        });
        return { ok: true, value: undefined };
      },
    );
    if (!outcome.ok) throw outcome.error;
  }

  /**
   * Poste de caisse authentifié par sa clé secrète, sans session de personne : envoi de la file
   * hors-ligne (ADR-0023). Tout refus est journalisé.
   */
  async authenticatePosDevice(
    deviceId: string,
    deviceSecret: string,
    meta: RequestMeta,
  ): Promise<{ id: string; tenantId: string }> {
    const device = await this.resolveDevice(deviceId);
    const ok =
      device !== null &&
      device.status === 'active' &&
      device.kind === 'pos' &&
      safeEqualHex(device.secretHash, sha256Hex(deviceSecret));
    if (!ok) {
      if (device) {
        await this.accessLog.record(device.tenantId, {
          event: 'sync.device_refused',
          deviceId,
          ip: meta.ip,
          detail: { deviceStatus: device.status, kind: device.kind },
        });
      }
      throw new UnauthorizedError('Poste non autorisé', 'device_not_authorized');
    }
    return { id: device.id, tenantId: device.tenantId };
  }

  // --- Accès aux données --------------------------------------------------------------------

  /** Lecture plateforme : le poste désigne l'officine avant toute authentification. */
  private async resolveDevice(deviceId: string): Promise<DeviceRecord | null> {
    if (!/^[0-9a-f-]{36}$/i.test(deviceId)) return null;
    return this.db.withPlatform(async (client) => {
      const { rows } = await client.query<{
        id: string;
        tenant_id: string;
        kind: 'pos' | 'backoffice';
        status: string;
        secret_hash: string;
      }>('SELECT id, tenant_id, kind, status, secret_hash FROM devices WHERE id = $1', [deviceId]);
      const d = rows[0];
      return d
        ? {
            id: d.id,
            tenantId: d.tenant_id,
            kind: d.kind,
            status: d.status,
            secretHash: d.secret_hash,
          }
        : null;
    });
  }

  private async findUserByLogin(client: PoolClient, login: string): Promise<UserRecord | null> {
    const { rows } = await client.query<UserRecord>('SELECT * FROM users WHERE login = $1', [
      login.trim().toLowerCase(),
    ]);
    return rows[0] ?? null;
  }

  private async getUser(client: PoolClient, userId: string): Promise<UserRecord> {
    const { rows } = await client.query<UserRecord>('SELECT * FROM users WHERE id = $1', [userId]);
    if (!rows[0]) throw new NotFoundError('Utilisateur introuvable');
    return rows[0];
  }
}

/**
 * Abonnement de l'officine courante (ADR-0010). Sans ligne d'abonnement (officines pilotes
 * créées avant l'inscription en ligne), l'accès reste ouvert.
 */
async function subscriptionBlock(client: PoolClient): Promise<SubscriptionInactiveError | null> {
  const { rows } = await client.query<{
    status: SubscriptionStatus;
    trial_ends_at: Date | null;
    paid_until: string | null;
  }>('SELECT status, trial_ends_at, paid_until FROM subscriptions');
  const sub = rows[0];
  if (!sub) return null;
  const access = subscriptionAccess(
    {
      status: sub.status,
      trialEndsAt: sub.trial_ends_at?.toISOString() ?? null,
      paidUntil: sub.paid_until,
    },
    new Date(Date.now()),
  );
  if (access.allowed) return null;
  return new SubscriptionInactiveError(
    `${ACCESS_LABELS[access.reason]} : l'accès à PHARVO est bloqué. Contactez l'équipe PHARVO (WhatsApp ou +221 77 887 78 61) pour activer votre abonnement.`,
  );
}
