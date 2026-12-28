import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConflictError, EmailUnavailableError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { backofficeLink, MailService } from '../mail/mail.service';
import { AccessLogService } from './access-log.service';
import { AuthService } from './auth.service';
import {
  ownerCodeRequired,
  type AuthContext,
  type LoginResult,
  type RequestMeta,
} from './auth.types';
import { DevicesService } from './devices.service';
import { revokeUserSessions } from './governance';
import { assertPasswordPolicy, hashSecret } from './secrets';
import { ThrottleService } from './throttle.service';
import { TokensService } from './tokens.service';

/** Demandes « mot de passe oublié » acceptées par adresse sur un quart d'heure. */
const RESETS_PER_EMAIL = 3;
/** Durée minimale de réponse : elle ne doit pas trahir l'existence d'un compte. */
const RESET_MIN_MS = process.env.VITEST ? 0 : 1500;

/** Appareil enregistré et session ouverte dans la foulée d'un lien. */
export interface OpenedAccess {
  device: { id: string };
  secret: string;
  session: LoginResult;
}

/** E-mail vérifié du compte et mot de passe oublié (ADR-0032). */
@Injectable()
export class AccountService {
  constructor(
    private readonly db: DatabaseService,
    private readonly mail: MailService,
    private readonly tokens: TokensService,
    private readonly auth: AuthService,
    private readonly devices: DevicesService,
    private readonly accessLog: AccessLogService,
    private readonly throttle: ThrottleService,
  ) {}

  // --- Ajout ou changement de son adresse e-mail ---------------------------------------------

  /** Envoie le lien de vérification ; l'adresse n'est inscrite au compte qu'après le clic. */
  async requestEmail(
    auth: AuthContext,
    email: string,
    password: string,
    meta: RequestMeta,
  ): Promise<void> {
    this.mail.assertConfigured();
    await this.auth.confirmPassword(auth, password, meta);
    const token = await this.db.withPlatform((client) =>
      this.tokens.issueWith(client, {
        purpose: 'email',
        email,
        tenantId: auth.tenantId,
        userId: auth.userId,
      }),
    );
    const sent = await this.mail.send({
      to: email,
      subject: 'Confirmez votre adresse e-mail PHARVO',
      lines: [
        'Vous avez demandé à utiliser cette adresse pour vous connecter à PHARVO.',
        'Le lien ci-dessous est valable 24 heures et ne sert qu’une fois. Si vous n’êtes pas à l’origine de cette demande, ne cliquez pas : rien ne changera.',
      ],
      action: { label: 'Confirmer mon adresse', url: backofficeLink('email', token) },
    });
    if (!sent) throw new EmailUnavailableError('L’e-mail n’a pas pu être envoyé. Réessayez.');
  }

  /** Ce que l'on confirme : affiché avant le clic, pour ne pas se rattacher au compte d'un autre. */
  async emailPreview(token: string) {
    return this.db.withPlatform(async (client) => {
      const t = await this.tokens.findWith(client, 'email', token);
      const { rows } = await client.query<{ full_name: string; name: string }>(
        `SELECT u.full_name, t.name FROM users u JOIN tenants t ON t.id = u.tenant_id
         WHERE u.id = $1`,
        [t.user_id],
      );
      return { email: t.email, fullName: rows[0]!.full_name, pharmacyName: rows[0]!.name };
    });
  }

  async confirmEmail(token: string, meta: RequestMeta): Promise<{ email: string }> {
    return this.db.withPlatform(async (client) => {
      const t = await this.tokens.findWith(client, 'email', token);
      await this.tokens.consumeWith(client, t.id);
      await this.db.asTenant(client, t.tenant_id!, async (c) => {
        await c
          .query('UPDATE users SET email = $2, email_verified_at = $3 WHERE id = $1', [
            t.user_id,
            t.email,
            new Date(Date.now()),
          ])
          .catch((err: { code?: string }) => {
            if (err.code === '23505')
              throw new ConflictError('Cette adresse e-mail est déjà utilisée par un autre compte');
            throw err;
          });
        await this.accessLog.recordWith(c, t.tenant_id!, {
          event: 'email.verified',
          userId: t.user_id!,
          ip: meta.ip,
          detail: { email: t.email },
        });
      });
      return { email: t.email };
    });
  }

  // --- Mot de passe oublié ----------------------------------------------------------------------

  /** Réponse identique que l'adresse soit connue ou non. */
  async requestReset(email: string, meta: RequestMeta): Promise<void> {
    this.mail.assertConfigured();
    await Promise.all([
      this.sendReset(email, meta),
      new Promise((resolve) => setTimeout(resolve, RESET_MIN_MS)),
    ]);
  }

  private async sendReset(email: string, meta: RequestMeta): Promise<void> {
    const keys = [{ key: `reset:${email}`, max: RESETS_PER_EMAIL }];
    if (await this.throttle.isBlocked(keys)) return;
    await this.throttle.fail(keys);
    const token = await this.db.withPlatform(async (client) => {
      const { rows } = await client.query<{ id: string; tenant_id: string }>(
        `SELECT id, tenant_id FROM users WHERE email = $1 AND status = 'active'`,
        [email],
      );
      const user = rows[0];
      if (!user) return null;
      const issued = await this.tokens.issueWith(client, {
        purpose: 'password',
        email,
        tenantId: user.tenant_id,
        userId: user.id,
      });
      await this.db.asTenant(client, user.tenant_id, (c) =>
        this.accessLog.recordWith(c, user.tenant_id, {
          event: 'password.reset_requested',
          userId: user.id,
          ip: meta.ip,
        }),
      );
      return issued;
    });
    if (!token) return;
    await this.mail.send({
      to: email,
      subject: 'Choisissez un nouveau mot de passe PHARVO',
      lines: [
        'Une demande de nouveau mot de passe a été faite pour votre compte PHARVO.',
        'Le lien ci-dessous est valable 1 heure et ne sert qu’une fois. Si vous n’êtes pas à l’origine de cette demande, ignorez ce message : votre mot de passe ne change pas.',
      ],
      action: {
        label: 'Choisir un nouveau mot de passe',
        url: backofficeLink('reinitialisation', token),
      },
    });
  }

  /**
   * Remplace le mot de passe : toutes les sessions sont fermées et les appareils devront redonner
   * le code à 6 chiffres s'il est exigé. Dans ce cas seulement, un titulaire qui n'a pas encore activé ce code (activation abandonnée)
   * n'a aucun autre moyen d'entrer : l'appareil est alors ajouté et mené à cette étape.
   */
  async confirmReset(
    token: string,
    password: string,
    deviceName: string,
    meta: RequestMeta,
  ): Promise<{ access: OpenedAccess | null }> {
    assertPasswordPolicy(password);
    const passwordHash = await hashSecret(password);
    const result = await this.db.withPlatform(async (client) => {
      const t = await this.tokens.findWith(client, 'password', token);
      await this.tokens.consumeWith(client, t.id);
      const tenantId = t.tenant_id!;
      const userId = t.user_id!;
      const access = await this.db.asTenant(client, tenantId, async (c) => {
        const { rows } = await c.query<{ is_owner: boolean; mfa_enabled_at: Date | null }>(
          `UPDATE users SET password_hash = $2, must_change_password = false, failed_attempts = 0,
             locked_until = NULL
           WHERE id = $1 AND status = 'active' RETURNING is_owner, mfa_enabled_at`,
          [userId, passwordHash],
        );
        const user = rows[0];
        if (!user) throw new ConflictError('Ce compte n’est plus actif');
        const revoked = await revokeUserSessions(c, userId, 'password_reset');
        await c.query('UPDATE trusted_devices SET trusted_until = $2 WHERE user_id = $1', [
          userId,
          new Date(Date.now()),
        ]);
        await this.accessLog.recordWith(c, tenantId, {
          event: 'password.reset',
          userId,
          ip: meta.ip,
          detail: { revokedSessions: revoked },
        });
        if (!ownerCodeRequired() || !user.is_owner || user.mfa_enabled_at) return null;
        const id = randomUUID();
        const { secret } = await this.devices.registerWith(
          c,
          { tenantId, userId, deviceId: id },
          deviceName,
          'backoffice',
          id,
        );
        const session = await this.auth.openSessionWith(c, tenantId, userId, id, meta);
        return { device: { id }, secret, session };
      });
      return { access, email: t.email };
    });
    await this.mail.send({
      to: result.email,
      subject: 'Votre mot de passe PHARVO a été changé',
      lines: [
        'Le mot de passe de votre compte PHARVO vient d’être remplacé et vos sessions ouvertes ont été fermées.',
        'Si ce n’est pas vous, contactez l’équipe PHARVO sans attendre.',
      ],
    });
    return { access: result.access };
  }
}
