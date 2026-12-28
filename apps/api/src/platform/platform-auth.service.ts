import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { decryptSecret, encryptSecret, randomToken, sha256Hex } from '../common/crypto';
import {
  AccountLockedError,
  ConflictError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from '../common/errors';
import { DatabaseService } from '../database/database.service';
import {
  assertPasswordPolicy,
  hashSecret,
  newTotpSecret,
  totpUri,
  verifySecret,
  verifyTotp,
} from '../identity/secrets';
import { LOCK_DURATION_MS, MAX_FAILED_ATTEMPTS, type RequestMeta } from '../identity/auth.types';

export const PLATFORM_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
export const PLATFORM_IDLE_MS = 30 * 60 * 1000;
/** Délai pour saisir le code après le mot de passe (installation de l'application comprise). */
const PENDING_TTL_MS = 30 * 60 * 1000;

export interface PlatformAuthContext {
  adminId: string;
  sessionId: string;
  email: string;
  fullName: string;
  mfaVerified: boolean;
  mfaEnrolled: boolean;
  mustChangePassword: boolean;
  ip: string | null;
}

export interface PlatformLoginResult {
  token: string;
  /** Étape suivante : activer la double authentification, ou saisir le code. */
  mfa: 'enrollment_required' | 'required';
}

interface AdminRow {
  id: string;
  email: string;
  full_name: string;
  password_hash: string;
  must_change_password: boolean;
  mfa_secret_enc: string | null;
  mfa_enabled_at: Date | null;
  mfa_last_step: string | null;
  failed_attempts: number;
  locked_until: Date | null;
  status: string;
}

const lockedNow = (admin: AdminRow): boolean =>
  admin.locked_until !== null && admin.locked_until.getTime() > Date.now();

type Outcome<T> = { ok: true; value: T } | { ok: false; error: Error };

const INVALID = () =>
  new UnauthorizedError('E-mail ou mot de passe incorrect', 'invalid_credentials');

/**
 * Comptes de l'équipe PHARVO (ADR-0010) : distincts des comptes des officines, mot de passe
 * + double authentification obligatoire, sessions courtes, chaque action journalisée.
 */
@Injectable()
export class PlatformAuthService {
  constructor(private readonly db: DatabaseService) {}

  async audit(
    client: PoolClient,
    adminId: string | null,
    event: string,
    targetId: string | null,
    detail: Record<string, unknown>,
    ip: string | null,
  ): Promise<void> {
    await client.query(
      `INSERT INTO platform_audit (admin_id, event, target_id, detail, ip)
       VALUES ($1, $2, $3, $4, $5)`,
      [adminId, event, targetId, JSON.stringify(detail), ip],
    );
  }

  /** Création d'un compte (outil en ligne de commande) : mot de passe provisoire à changer. */
  async createAdmin(email: string, fullName: string): Promise<{ temporaryPassword: string }> {
    const temporaryPassword = `${randomToken(12)}A7`;
    const hash = await hashSecret(temporaryPassword);
    await this.db.withPlatform(async (client) => {
      const exists = await client.query('SELECT 1 FROM platform_admins WHERE email = $1', [
        email.trim().toLowerCase(),
      ]);
      if (exists.rowCount) throw new ConflictError('Un compte existe déjà pour cet e-mail');
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO platform_admins (email, full_name, password_hash) VALUES ($1, $2, $3)
         RETURNING id`,
        [email.trim().toLowerCase(), fullName.trim(), hash],
      );
      await this.audit(client, null, 'admin.created', rows[0]!.id, { email }, null);
    });
    return { temporaryPassword };
  }

  /**
   * Mot de passe oublié d'un administrateur : réservé à qui a l'accès direct à la base (script).
   * Ferme ses sessions. La double authentification reste exigée, sauf téléphone perdu.
   * Sans adresse, vise le seul compte actif ; s'il y en a plusieurs, l'adresse est obligatoire.
   */
  async resetAdmin(
    email: string | null,
    newPhone = false,
  ): Promise<{ email: string; temporaryPassword: string }> {
    const temporaryPassword = `${randomToken(12)}A7`;
    const hash = await hashSecret(temporaryPassword);
    const target = await this.db.withPlatform(async (client) => {
      const { rows } = await client.query<{ id: string; email: string }>(
        `SELECT id, email FROM platform_admins
         WHERE status = 'active' AND ($1::text IS NULL OR email = $1) FOR UPDATE`,
        [email?.trim().toLowerCase() ?? null],
      );
      if (!rows.length) throw new NotFoundError('Aucun compte actif pour cette adresse');
      if (rows.length > 1) throw new ConflictError('Plusieurs comptes : précisez --email');
      const admin = rows[0]!;
      await client.query(
        `UPDATE platform_admins SET password_hash = $2, must_change_password = true,
           failed_attempts = 0, locked_until = NULL,
           mfa_secret_enc = CASE WHEN $3 THEN NULL ELSE mfa_secret_enc END,
           mfa_enabled_at = CASE WHEN $3 THEN NULL ELSE mfa_enabled_at END,
           mfa_last_step = CASE WHEN $3 THEN NULL ELSE mfa_last_step END
         WHERE id = $1`,
        [admin.id, hash, newPhone],
      );
      await client.query(
        'UPDATE platform_sessions SET revoked_at = $2 WHERE admin_id = $1 AND revoked_at IS NULL',
        [admin.id, new Date(Date.now())],
      );
      await this.audit(client, null, 'admin.password_reset', admin.id, { newPhone }, null);
      return admin;
    });
    return { email: target.email, temporaryPassword };
  }

  async login(email: string, password: string, meta: RequestMeta): Promise<PlatformLoginResult> {
    const outcome = await this.db.withPlatform(
      async (client): Promise<Outcome<PlatformLoginResult>> => {
        const admin = await this.byEmail(client, email);
        const fail = async (reason: string, error: Error = INVALID()) => {
          await this.audit(
            client,
            admin?.id ?? null,
            'login.failure',
            null,
            { email, reason },
            meta.ip,
          );
          return { ok: false as const, error };
        };
        if (admin && lockedNow(admin)) {
          return fail('locked', new AccountLockedError('Compte verrouillé temporairement'));
        }
        if (!admin || !(await verifySecret(admin.password_hash, password))) {
          if (admin) await this.registerFailure(client, admin);
          return fail(admin ? 'bad_password' : 'unknown_email');
        }
        if (admin.status !== 'active') return fail('disabled');
        await client.query(
          'UPDATE platform_admins SET failed_attempts = 0, locked_until = NULL WHERE id = $1',
          [admin.id],
        );
        const token = randomToken();
        await client.query(
          `INSERT INTO platform_sessions (admin_id, token_hash, ip, expires_at, created_at, last_seen_at)
           VALUES ($1, $2, $3, $4, $5, $5)`,
          [
            admin.id,
            sha256Hex(token),
            meta.ip,
            new Date(Date.now() + PENDING_TTL_MS),
            new Date(Date.now()),
          ],
        );
        await this.audit(client, admin.id, 'login.password_ok', null, {}, meta.ip);
        return {
          ok: true,
          value: { token, mfa: admin.mfa_enabled_at ? 'required' : 'enrollment_required' },
        };
      },
    );
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  }

  async authenticate(token: string): Promise<PlatformAuthContext> {
    const outcome = await this.db.withPlatform(
      async (client): Promise<Outcome<PlatformAuthContext>> => {
        const { rows } = await client.query<{
          session_id: string;
          admin_id: string;
          mfa_verified: boolean;
          ip: string | null;
          last_seen_at: Date;
          expires_at: Date;
          revoked_at: Date | null;
          email: string;
          full_name: string;
          status: string;
          mfa_enabled_at: Date | null;
          must_change_password: boolean;
        }>(
          `SELECT s.id AS session_id, s.admin_id, s.mfa_verified, s.ip, s.last_seen_at,
                  s.expires_at, s.revoked_at, a.email, a.full_name, a.status, a.mfa_enabled_at,
                  a.must_change_password
           FROM platform_sessions s JOIN platform_admins a ON a.id = s.admin_id
           WHERE s.token_hash = $1`,
          [sha256Hex(token)],
        );
        const s = rows[0];
        const now = Date.now();
        const invalid = new UnauthorizedError('Session expirée', 'invalid_session');
        if (!s || s.revoked_at) return { ok: false, error: invalid };
        if (
          s.status !== 'active' ||
          s.expires_at.getTime() <= now ||
          now - s.last_seen_at.getTime() > PLATFORM_IDLE_MS
        ) {
          await client.query('UPDATE platform_sessions SET revoked_at = now() WHERE id = $1', [
            s.session_id,
          ]);
          return { ok: false, error: invalid };
        }
        // Horloge du serveur d'application partout (et non celle de la base) : une seule référence.
        await client.query('UPDATE platform_sessions SET last_seen_at = $2 WHERE id = $1', [
          s.session_id,
          new Date(now),
        ]);
        return {
          ok: true,
          value: {
            adminId: s.admin_id,
            sessionId: s.session_id,
            email: s.email,
            fullName: s.full_name,
            mfaVerified: s.mfa_verified,
            mfaEnrolled: s.mfa_enabled_at !== null,
            mustChangePassword: s.must_change_password,
            ip: s.ip,
          },
        };
      },
    );
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  }

  /** Première connexion : génère le secret à enregistrer dans l'application d'authentification. */
  async setupMfa(auth: PlatformAuthContext): Promise<{ secret: string; uri: string }> {
    if (auth.mfaEnrolled) throw new ConflictError('Double authentification déjà activée');
    // Tant que la double authentification n'est pas activée, le même secret est réaffiché :
    // un code QR déjà scanné reste valable si la session expire avant la validation.
    const secret = await this.db.withPlatform(async (client) => {
      const admin = (await this.byId(client, auth.adminId))!;
      if (admin.mfa_secret_enc) return decryptSecret(admin.mfa_secret_enc);
      const fresh = newTotpSecret();
      await client.query('UPDATE platform_admins SET mfa_secret_enc = $2 WHERE id = $1', [
        auth.adminId,
        encryptSecret(fresh),
      ]);
      return fresh;
    });
    return { secret, uri: totpUri(secret, `PHARVO admin (${auth.email})`) };
  }

  /** Active (première fois) ou vérifie le code à 6 chiffres ; ouvre la session complète. */
  async verifyMfa(auth: PlatformAuthContext, code: string): Promise<{ expiresAt: string }> {
    const outcome = await this.db.withPlatform(
      async (client): Promise<Outcome<{ expiresAt: string }>> => {
        const admin = (await this.byId(client, auth.adminId, true))!;
        if (lockedNow(admin)) return this.closeLocked(client, auth);
        if (!admin.mfa_secret_enc) {
          return { ok: false, error: new ValidationError('Générez d’abord le code QR') };
        }
        const last = admin.mfa_last_step === null ? null : Number(admin.mfa_last_step);
        const step = verifyTotp(decryptSecret(admin.mfa_secret_enc), code, last);
        if (step === null) {
          await this.registerFailure(client, admin);
          await this.audit(client, admin.id, 'mfa.failure', null, {}, auth.ip);
          return { ok: false, error: new UnauthorizedError('Code incorrect', 'invalid_code') };
        }
        await client.query(
          `UPDATE platform_admins SET mfa_last_step = $2, failed_attempts = 0,
             mfa_enabled_at = coalesce(mfa_enabled_at, now()) WHERE id = $1`,
          [admin.id, step],
        );
        const expiresAt = new Date(Date.now() + PLATFORM_SESSION_TTL_MS);
        await client.query(
          'UPDATE platform_sessions SET mfa_verified = true, expires_at = $2 WHERE id = $1',
          [auth.sessionId, expiresAt],
        );
        await this.audit(
          client,
          admin.id,
          admin.mfa_enabled_at ? 'login.success' : 'mfa.enabled',
          null,
          {},
          auth.ip,
        );
        return { ok: true, value: { expiresAt: expiresAt.toISOString() } };
      },
    );
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  }

  async changePassword(auth: PlatformAuthContext, current: string, next: string): Promise<void> {
    assertPasswordPolicy(next);
    if (current === next) throw new ValidationError('Le nouveau mot de passe doit être différent');
    const hash = await hashSecret(next);
    const outcome = await this.db.withPlatform(async (client): Promise<Outcome<null>> => {
      const admin = (await this.byId(client, auth.adminId, true))!;
      if (lockedNow(admin)) return this.closeLocked(client, auth);
      if (!(await verifySecret(admin.password_hash, current))) {
        await this.registerFailure(client, admin);
        return {
          ok: false,
          error: new UnauthorizedError('Mot de passe actuel incorrect', 'invalid_credentials'),
        };
      }
      await client.query(
        'UPDATE platform_admins SET password_hash = $2, must_change_password = false WHERE id = $1',
        [admin.id, hash],
      );
      // Les autres sessions de ce compte sont fermées.
      await client.query(
        'UPDATE platform_sessions SET revoked_at = now() WHERE admin_id = $1 AND id <> $2 AND revoked_at IS NULL',
        [admin.id, auth.sessionId],
      );
      await this.audit(client, admin.id, 'password.changed', null, {}, auth.ip);
      return { ok: true, value: null };
    });
    if (!outcome.ok) throw outcome.error;
  }

  async logout(auth: PlatformAuthContext): Promise<void> {
    await this.db.withPlatform(async (client) => {
      await client.query('UPDATE platform_sessions SET revoked_at = now() WHERE id = $1', [
        auth.sessionId,
      ]);
      await this.audit(client, auth.adminId, 'logout', null, {}, auth.ip);
    });
  }

  private async registerFailure(client: PoolClient, admin: AdminRow): Promise<void> {
    // Incrément fait par la base : des essais envoyés en parallèle comptent tous.
    await client.query(
      `UPDATE platform_admins SET
         locked_until = CASE WHEN failed_attempts + 1 >= $2 THEN $3 ELSE locked_until END,
         failed_attempts = CASE WHEN failed_attempts + 1 >= $2 THEN 0 ELSE failed_attempts + 1 END
       WHERE id = $1`,
      [admin.id, MAX_FAILED_ATTEMPTS, new Date(Date.now() + LOCK_DURATION_MS)],
    );
  }

  /** Compte verrouillé pendant une session : la session est fermée, aucun autre essai possible. */
  private async closeLocked(
    client: PoolClient,
    auth: PlatformAuthContext,
  ): Promise<{ ok: false; error: Error }> {
    await client.query('UPDATE platform_sessions SET revoked_at = now() WHERE id = $1', [
      auth.sessionId,
    ]);
    await this.audit(client, auth.adminId, 'session.locked', null, {}, auth.ip);
    return { ok: false, error: new AccountLockedError('Compte verrouillé temporairement') };
  }

  private async byEmail(client: PoolClient, email: string): Promise<AdminRow | null> {
    const { rows } = await client.query<AdminRow>(
      'SELECT * FROM platform_admins WHERE email = $1 FOR UPDATE',
      [email.trim().toLowerCase()],
    );
    return rows[0] ?? null;
  }

  private async byId(client: PoolClient, id: string, lock = false): Promise<AdminRow | null> {
    const { rows } = await client.query<AdminRow>(
      `SELECT * FROM platform_admins WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`,
      [id],
    );
    return rows[0] ?? null;
  }
}
