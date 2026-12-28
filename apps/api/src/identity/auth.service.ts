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
  NewDeviceError,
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
  DEVICE_TRUST_MS,
  MFA_ENROLL_TTL_MS,
  MFA_PENDING_TTL_MS,
  SESSION_IDLE_MS,
  SESSION_TTL_MS,
  ownerCodeRequired,
  type AuthContext,
  type LoginResult,
  type MfaState,
  type RequestMeta,
} from './auth.types';
import { governanceOp } from './governance';
import { ThrottleService, type ThrottleKey } from './throttle.service';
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
  email: string | null;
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

/** Échecs tolérés, toutes adresses confondues, sur un identifiant porté par plusieurs officines. */
const SHARED_LOGIN_MAX_FAILURES = 20;

const lockedNow = (user: UserRecord): boolean =>
  user.locked_until !== null && user.locked_until.getTime() > Date.now();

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
    private readonly throttle: ThrottleService,
  ) {}

  // --- Ajout d'un appareil par le titulaire -----------------------------------------------

  /**
   * Ajoute l'appareil utilisé au moyen du compte du titulaire : son e-mail (ou identifiant) et son
   * mot de passe, plus le code de son application si `ownerCodeRequired`. Remplace la recopie des
   * codes du poste. Pour un appareil de back-office, la session du titulaire est ouverte dans la
   * foulée.
   */
  async enrollDevice(
    input: {
      login: string;
      password: string;
      code?: string | undefined;
      deviceName: string;
      kind: DeviceKind;
    },
    meta: RequestMeta,
  ): Promise<{ device: DeviceView; secret: string; session: LoginResult | null }> {
    const login = input.login.trim().toLowerCase();
    // L'identifiant n'est unique que dans une officine : on cherche les titulaires de toutes les
    // officines, puis le mot de passe départage.
    const candidates = await this.db.withPlatform(async (client) => {
      const { rows } = await client.query<{ tenant_id: string; id: string }>(
        // Une adresse contient toujours « @ », un identifiant jamais : aucune confusion possible.
        `SELECT tenant_id, id FROM users WHERE (login = $1 OR email = $1) AND is_owner`,
        [login],
      );
      return rows;
    });
    // Identifiant porté par plusieurs officines : un échec ne désigne aucun compte. On ne verrouille
    // donc personne ; ce sont les essais eux-mêmes qui sont limités.
    const shared = candidates.length > 1;
    const throttleKeys: ThrottleKey[] = [
      { key: `enroll:${login}:${meta.ip ?? '-'}`, max: MAX_FAILED_ATTEMPTS },
      { key: `enroll:${login}`, max: SHARED_LOGIN_MAX_FAILURES },
    ];
    const locked = () =>
      new AccountLockedError('Compte verrouillé temporairement après plusieurs échecs');
    if (shared && (await this.throttle.isBlocked(throttleKeys))) throw locked();

    const matches: { tenantId: string; user: UserRecord }[] = [];
    let lockedCount = 0;
    for (const c of candidates) {
      await this.db.withTenant(c.tenant_id, async (client) => {
        const user = await this.getUserForUpdate(client, c.id);
        // Compte verrouillé : le mot de passe n'est pas examiné, la réponse n'en dit donc rien.
        const isLocked = lockedNow(user);
        const valid = await verifySecret(isLocked ? null : user.password_hash, input.password);
        if (valid) {
          matches.push({ tenantId: c.tenant_id, user });
          return;
        }
        if (isLocked) lockedCount += 1;
        else if (!shared) await this.registerFailure(client, user);
        await this.accessLog.recordWith(client, c.tenant_id, {
          event: 'device.enroll_failure',
          userId: user.id,
          ip: meta.ip,
          detail: { login, reason: isLocked ? 'locked' : 'bad_secret' },
        });
      });
    }
    if (!candidates.length) await verifySecret(null, input.password);
    if (matches.length !== 1) {
      if (candidates.length && lockedCount === candidates.length) throw locked();
      if (shared) await this.throttle.fail(throttleKeys);
      throw INVALID_CREDENTIALS();
    }
    const { tenantId, user: matched } = matches[0]!;

    const outcome = await this.db.withTenant(
      tenantId,
      async (
        client,
      ): Promise<Outcome<{ device: DeviceView; secret: string; session: LoginResult | null }>> => {
        const fail = async (reason: string, error: Error) => {
          await this.accessLog.recordWith(client, tenantId, {
            event: 'device.enroll_failure',
            userId: matched.id,
            ip: meta.ip,
            detail: { login, reason },
          });
          return { ok: false as const, error };
        };
        // Relu sous verrou : un même code envoyé deux fois en parallèle ne sert qu'une fois.
        const user = await this.getUserForUpdate(client, matched.id);
        if (lockedNow(user)) return fail('locked', locked());
        if (user.status !== 'active') return fail(`status_${user.status}`, INVALID_CREDENTIALS());
        const lastStep = user.mfa_last_step === null ? null : Number(user.mfa_last_step);
        let step = lastStep;
        if (ownerCodeRequired()) {
          if (!user.mfa_enabled_at || !user.mfa_secret_enc) {
            return fail(
              'mfa_not_enrolled',
              new ForbiddenError(
                "Activez d'abord la double authentification depuis votre premier poste, puis recommencez",
              ),
            );
          }
          if (!input.code) {
            return fail(
              'mfa_code_missing',
              new NewDeviceError(
                'Saisissez le code à 6 chiffres de votre application d’authentification',
                'mfa_code_required',
              ),
            );
          }
          step = verifyTotp(decryptSecret(user.mfa_secret_enc), input.code, lastStep);
          if (step === null) {
            await this.registerFailure(client, user);
            return fail(
              'bad_mfa_code',
              new UnauthorizedError('Code de vérification invalide', 'invalid_mfa_code'),
            );
          }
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
            `INSERT INTO auth_sessions (tenant_id, user_id, device_id, token_hash, method, mfa_verified, expires_at,
               last_seen_at)
             VALUES ($1, $2, $3, $4, 'password', true, $5, $6) RETURNING id`,
            [
              tenantId,
              user.id,
              created.device.id,
              sha256Hex(token),
              expiresAt,
              new Date(Date.now()),
            ],
          );
          sessionId = rows[0]!.id;
          if (ownerCodeRequired()) {
            await this.trustDeviceWith(client, tenantId, user.id, created.device.id);
          }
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

  /**
   * Connexion par e-mail et mot de passe (ADR-0032). L'adresse vérifiée désigne le compte et donc
   * l'officine ; l'appareil, s'il est déjà connu, est présenté sans rien demander. Sur un appareil
   * inconnu, la réponse `new_device` mène le titulaire à `enrollDevice` ; un employé demande au
   * titulaire d'ajouter l'appareil.
   */
  async loginWithEmail(
    input: {
      email: string;
      password: string;
      deviceId?: string | undefined;
      deviceSecret?: string | undefined;
    },
    meta: RequestMeta,
  ): Promise<LoginResult> {
    const found = await this.db.withPlatform(async (client) => {
      const { rows } = await client.query<{ id: string; tenant_id: string }>(
        'SELECT id, tenant_id FROM users WHERE email = $1',
        [input.email],
      );
      return rows[0] ?? null;
    });
    if (!found) {
      await verifySecret(null, input.password);
      throw INVALID_CREDENTIALS();
    }
    const known = input.deviceId ? await this.resolveDevice(input.deviceId) : null;
    const device =
      known &&
      known.tenantId === found.tenant_id &&
      known.status === 'active' &&
      known.kind === 'backoffice' &&
      safeEqualHex(known.secretHash, sha256Hex(input.deviceSecret ?? ''))
        ? known
        : null;
    return this.signIn(
      {
        tenantId: found.tenant_id,
        device,
        method: 'password',
        login: input.email,
        secret: input.password,
        find: (client) => this.getUserForUpdate(client, found.id),
      },
      meta,
    );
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

    return this.signIn(
      {
        tenantId: device.tenantId,
        device,
        method,
        login,
        secret,
        find: (client) => this.findUserByLogin(client, login, true),
      },
      meta,
    );
  }

  /** Vérifications communes à toutes les connexions, puis ouverture de la session. */
  private async signIn(
    request: {
      tenantId: string;
      /** Absent : appareil inconnu (connexion par e-mail seulement). */
      device: DeviceRecord | null;
      method: 'password' | 'pin';
      login: string;
      secret: string;
      find: (client: PoolClient) => Promise<UserRecord | null>;
    },
    meta: RequestMeta,
  ): Promise<LoginResult> {
    const { tenantId, device, method, login, secret } = request;
    const deviceId = device?.id ?? null;
    const outcome = await this.db.withTenant(
      tenantId,
      async (client): Promise<Outcome<LoginResult>> => {
        const user = await request.find(client);
        const fail = async (reason: string, error: Error = INVALID_CREDENTIALS()) => {
          await this.accessLog.recordWith(client, tenantId, {
            event: 'login.failure',
            userId: user?.id ?? null,
            deviceId,
            ip: meta.ip,
            detail: { login, method, reason },
          });
          return { ok: false as const, error };
        };

        if (user && lockedNow(user)) {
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
            new ForbiddenError('Le titulaire se connecte par mot de passe'),
          );
        }
        if (method === 'pin' && device?.kind !== 'pos') {
          return fail(
            'pin_not_allowed_on_device',
            new ForbiddenError('Connexion par PIN réservée aux postes de caisse'),
          );
        }

        await client.query(
          'UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = $1',
          [user.id],
        );
        if (!deviceId) {
          if (user.is_owner && (user.mfa_enabled_at || !ownerCodeRequired())) {
            return fail('new_device', new NewDeviceError('Nouvel appareil à ajouter'));
          }
          return fail(
            'unknown_device',
            new NewDeviceError(
              user.is_owner
                ? 'Votre double authentification n’est pas encore activée. Utilisez l’appareil de votre activation, ou « Mot de passe oublié » pour recevoir un nouveau lien.'
                : 'Cet appareil n’est pas encore ajouté à la pharmacie. Demandez au titulaire de s’y connecter une fois.',
              'device_not_authorized',
            ),
          );
        }
        return {
          ok: true,
          value: await this.openSessionWith(client, tenantId, user.id, deviceId, meta, method),
        };
      },
    );
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  }

  /**
   * Ouvre une session pour une personne déjà vérifiée par l'appelant, dans sa transaction. Le
   * titulaire doit encore donner son code si `ownerCodeRequired`, sauf sur un appareil où il l'a
   * fait depuis moins de 30 jours.
   */
  async openSessionWith(
    client: PoolClient,
    tenantId: string,
    userId: string,
    deviceId: string,
    meta: RequestMeta,
    method: 'password' | 'pin' = 'password',
  ): Promise<LoginResult> {
    const user = await this.getUser(client, userId);
    const now = Date.now();
    const trusted =
      ownerCodeRequired() && user.is_owner && user.mfa_enabled_at !== null
        ? Boolean(
            (
              await client.query(
                `SELECT 1 FROM trusted_devices
                 WHERE user_id = $1 AND device_id = $2 AND trusted_until > $3`,
                [userId, deviceId, new Date(now)],
              )
            ).rowCount,
          )
        : false;
    const mfa: MfaState =
      !ownerCodeRequired() || !user.is_owner || trusted
        ? 'none'
        : user.mfa_enabled_at
          ? 'required'
          : 'enrollment_required';
    const ttl = {
      none: SESSION_TTL_MS,
      required: MFA_PENDING_TTL_MS,
      enrollment_required: MFA_ENROLL_TTL_MS,
    }[mfa];
    const token = randomToken();
    const expiresAt = new Date(now + ttl);
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO auth_sessions (tenant_id, user_id, device_id, token_hash, method, mfa_verified, expires_at,
         last_seen_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [
        tenantId,
        userId,
        deviceId,
        sha256Hex(token),
        method,
        mfa === 'none',
        expiresAt,
        new Date(now),
      ],
    );
    await this.accessLog.recordWith(client, tenantId, {
      event: 'login.success',
      userId,
      deviceId,
      sessionId: rows[0]!.id,
      ip: meta.ip,
      detail: { method, mfa, ...(trusted ? { trustedDevice: true } : {}) },
    });
    return {
      token,
      expiresAt: expiresAt.toISOString(),
      mfa,
      user: { id: user.id, fullName: user.full_name, login: user.login, isOwner: user.is_owner },
    };
  }

  /** Code à 6 chiffres donné : pas de nouveau code sur cet appareil de back-office avant 30 jours. */
  private async trustDeviceWith(
    client: PoolClient,
    tenantId: string,
    userId: string,
    deviceId: string,
  ): Promise<void> {
    await client.query(
      `INSERT INTO trusted_devices (tenant_id, user_id, device_id, trusted_until)
       SELECT tenant_id, $2, id, $4 FROM devices
       WHERE id = $3 AND tenant_id = $1 AND kind = 'backoffice'
       ON CONFLICT (tenant_id, user_id, device_id) DO UPDATE SET trusted_until = $4`,
      [tenantId, userId, deviceId, new Date(Date.now() + DEVICE_TRUST_MS)],
    );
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
    if (lockedNow(user)) return { ok: false, reason: 'locked' };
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
    // Incrément fait par la base : des essais envoyés en parallèle comptent tous.
    await client.query(
      `UPDATE users SET
         locked_until = CASE WHEN failed_attempts + 1 >= $2 THEN $3 ELSE locked_until END,
         failed_attempts = CASE WHEN failed_attempts + 1 >= $2 THEN 0 ELSE failed_attempts + 1 END
       WHERE id = $1`,
      [user.id, MAX_FAILED_ATTEMPTS, new Date(Date.now() + LOCK_DURATION_MS)],
    );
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
          device_kind: 'pos' | 'backoffice';
          must_change_password: boolean;
        }>(
          `SELECT s.user_id, s.device_id, s.mfa_verified, s.last_seen_at, s.expires_at, s.revoked_at,
                u.status AS user_status, u.is_owner, u.mfa_enabled_at, u.must_change_password,
                d.status AS device_status, d.kind AS device_kind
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
          await client.query('UPDATE auth_sessions SET last_seen_at = $2 WHERE id = $1', [
            located.id,
            new Date(now),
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
            mfaVerified: s.mfa_verified || !ownerCodeRequired(),
            mfaEnrolled: s.mfa_enabled_at !== null,
            passwordChangeRequired: s.must_change_password && s.device_kind === 'backoffice',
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
        const user = await this.getUserForUpdate(client, auth.userId);
        if (lockedNow(user)) return this.closeLocked(client, auth, meta);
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
        await this.trustDeviceWith(client, auth.tenantId, auth.userId, auth.deviceId);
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

  /**
   * Compte verrouillé pendant une session : la session est fermée. Sans cela, un voleur de mot de
   * passe pourrait essayer des codes à 6 chiffres sans limite.
   */
  private async closeLocked(
    client: PoolClient,
    auth: AuthContext,
    meta: RequestMeta,
  ): Promise<{ ok: false; error: Error }> {
    await client.query(
      `UPDATE auth_sessions SET revoked_at = now(), revoked_reason = 'account_locked'
       WHERE id = $1 AND revoked_at IS NULL`,
      [auth.sessionId],
    );
    await this.accessLog.recordWith(client, auth.tenantId, {
      event: 'session.locked',
      userId: auth.userId,
      deviceId: auth.deviceId,
      sessionId: auth.sessionId,
      ip: meta.ip,
    });
    return {
      ok: false,
      error: new AccountLockedError('Compte verrouillé temporairement après plusieurs échecs'),
    };
  }

  // --- Session courante ---------------------------------------------------------------------

  async me(auth: AuthContext): Promise<
    LoginResult['user'] & {
      mfaEnrolled: boolean;
      mfaVerified: boolean;
      mustChangePassword: boolean;
      email: string | null;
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
        email: u.email,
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
        const user = await this.getUserForUpdate(client, auth.userId);
        if (lockedNow(user)) return this.closeLocked(client, auth, meta);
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
        await client.query(
          'UPDATE trusted_devices SET trusted_until = $3 WHERE user_id = $1 AND device_id <> $2',
          [auth.userId, auth.deviceId, new Date(Date.now())],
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

  /** Redemande son mot de passe à la personne connectée, avant un changement sensible. */
  async confirmPassword(auth: AuthContext, password: string, meta: RequestMeta): Promise<void> {
    const outcome = await this.db.withTenant(
      auth.tenantId,
      async (client): Promise<Outcome<void>> => {
        const user = await this.getUserForUpdate(client, auth.userId);
        if (lockedNow(user)) return this.closeLocked(client, auth, meta);
        if (!(await verifySecret(user.password_hash, password))) {
          await this.registerFailure(client, user);
          await this.accessLog.recordWith(client, auth.tenantId, {
            event: 'password.confirm_failure',
            userId: auth.userId,
            sessionId: auth.sessionId,
            ip: meta.ip,
          });
          return { ok: false, error: new ForbiddenError('Mot de passe incorrect') };
        }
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

  private async findUserByLogin(
    client: PoolClient,
    login: string,
    lock = false,
  ): Promise<UserRecord | null> {
    const { rows } = await client.query<UserRecord>(
      `SELECT * FROM users WHERE login = $1 ${lock ? 'FOR UPDATE' : ''}`,
      [login.trim().toLowerCase()],
    );
    return rows[0] ?? null;
  }

  /** Même lecture, ligne verrouillée : les essais sur un compte passent un par un. */
  private async getUserForUpdate(client: PoolClient, userId: string): Promise<UserRecord> {
    const { rows } = await client.query<UserRecord>(
      'SELECT * FROM users WHERE id = $1 FOR UPDATE',
      [userId],
    );
    if (!rows[0]) throw new NotFoundError('Utilisateur introuvable');
    return rows[0];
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
