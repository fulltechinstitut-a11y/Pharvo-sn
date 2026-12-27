import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  SIGNUP_ACTIONS,
  SIGNUP_STATUS_LABELS,
  signupActionAllowed,
  subscriptionAccess,
  TRIAL_DAYS,
  type SignupAction,
  type AccessReason,
  type PlanKey,
  type SignupInput,
  type SignupStatus,
  type SubscriptionAction,
  type SubscriptionStatus,
} from '@pharvo/domain';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import type { RequestMeta } from '../identity/auth.types';
import { TokensService } from '../identity/tokens.service';
import { backofficeLink, MailService } from '../mail/mail.service';
import { PlatformAuthService, type PlatformAuthContext } from './platform-auth.service';

/**
 * Demandes publiques acceptées par adresse IP et par heure. Volontairement large : derrière un
 * opérateur mobile ou la redirection de Vercel, plusieurs officines peuvent partager une adresse.
 */
const SIGNUPS_PER_IP_PER_HOUR = 30;
/**
 * Accusés de réception envoyés sur 24 h, toutes adresses confondues. Au-delà, la demande est
 * enregistrée sans e-mail : une rafale n'épuise pas le quota utile aux liens d'accès.
 */
const SIGNUP_RECEIPTS_PER_DAY = 30;
const DAY_MS = 86_400_000;

export interface SignupView {
  id: string;
  pharmacyName: string;
  city: string;
  address: string | null;
  ownerFullName: string;
  email: string;
  phone: string;
  licenseNumber: string | null;
  plan: PlanKey;
  message: string | null;
  status: SignupStatus;
  createdAt: string;
  decidedAt: string | null;
  decidedByName: string | null;
  decisionReason: string | null;
  activatedAt: string | null;
  tenantId: string | null;
}

export interface TenantAdminView {
  id: string;
  name: string;
  createdAt: string;
  ownerName: string | null;
  ownerLogin: string | null;
  activeDevices: number;
  lastActivityAt: string | null;
  subscription: {
    plan: PlanKey;
    status: SubscriptionStatus;
    trialEndsAt: string | null;
    paidUntil: string | null;
    access: { allowed: boolean; reason: AccessReason };
  } | null;
}

/**
 * Inscription en ligne (demande publique), validation par l'équipe PHARVO, abonnements
 * (ADR-0010). Chaque décision est écrite au journal de la plateforme.
 */
@Injectable()
export class PlatformService {
  constructor(
    private readonly db: DatabaseService,
    private readonly auth: PlatformAuthService,
    private readonly tokens: TokensService,
    private readonly mail: MailService,
  ) {}

  async submitSignup(input: SignupInput, meta: RequestMeta): Promise<{ id: string }> {
    // Champ piège rempli : réponse identique, rien n'est enregistré.
    if (input.website) return { id: '00000000-0000-4000-8000-000000000000' };
    const { id, receipt } = await this.db.withPlatform(async (client) => {
      // Une demande à la fois : des envois simultanés ne contournent ni les limites ni le doublon.
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('signup', 0))`);
      if (meta.ip) {
        const { rows } = await client.query<{ n: string }>(
          `SELECT count(*) AS n FROM signup_requests
           WHERE ip = $1 AND created_at > now() - interval '1 hour'`,
          [meta.ip],
        );
        if (Number(rows[0]!.n) >= SIGNUPS_PER_IP_PER_HOUR) {
          throw new ConflictError(
            'Trop de demandes envoyées depuis cette connexion. Réessayez dans une heure ou contactez l’équipe PHARVO.',
          );
        }
      }
      const pending = await client.query(
        `SELECT 1 FROM signup_requests WHERE email = $1
           AND (status IN ('pending', 'in_review', 'info_requested')
                OR (status = 'approved' AND activated_at IS NULL))`,
        [input.email],
      );
      if (pending.rowCount) {
        throw new ConflictError(
          'Une demande est déjà en cours pour cette adresse e-mail. L’équipe PHARVO vous contactera.',
        );
      }
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO signup_requests (pharmacy_name, city, address, owner_full_name, email, phone,
           license_number, plan, message, ip)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [
          input.pharmacyName,
          input.city,
          input.address,
          input.ownerFullName,
          input.email,
          input.phone,
          input.licenseNumber,
          input.plan,
          input.message,
          meta.ip,
        ],
      );
      await this.auth.audit(
        client,
        null,
        'signup.submitted',
        rows[0]!.id,
        {
          email: input.email,
          plan: input.plan,
        },
        meta.ip,
      );
      const recent = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM signup_requests
         WHERE created_at > now() - interval '24 hours'`,
      );
      return { id: rows[0]!.id, receipt: recent.rows[0]!.n <= SIGNUP_RECEIPTS_PER_DAY };
    });
    if (!receipt) return { id };
    // Aucun texte saisi par le demandeur : ce message part vers une adresse non vérifiée.
    await this.mail.send({
      to: input.email,
      subject: 'Votre demande d’inscription à PHARVO est bien reçue',
      lines: [
        'Nous avons bien reçu votre demande. L’équipe PHARVO vérifie votre officine, puis vous envoie un lien pour créer votre compte.',
        'Si vous n’êtes pas à l’origine de cette demande, ignorez ce message.',
      ],
    });
    return { id };
  }

  async listSignups(status?: SignupStatus): Promise<SignupView[]> {
    return this.db.withPlatform(async (client) => {
      const { rows } = await client.query<{
        id: string;
        pharmacy_name: string;
        city: string;
        address: string | null;
        owner_full_name: string;
        email: string;
        phone: string;
        license_number: string | null;
        plan: PlanKey;
        message: string | null;
        status: SignupStatus;
        created_at: Date;
        decided_at: Date | null;
        decided_by_name: string | null;
        decision_reason: string | null;
        activated_at: Date | null;
        tenant_id: string | null;
      }>(
        `SELECT r.*, a.full_name AS decided_by_name
         FROM signup_requests r LEFT JOIN platform_admins a ON a.id = r.decided_by
         ${status ? 'WHERE r.status = $1' : ''}
         ORDER BY (r.status IN ('pending', 'in_review', 'info_requested')) DESC, r.created_at DESC
         LIMIT 300`,
        status ? [status] : [],
      );
      return rows.map((r) => ({
        id: r.id,
        pharmacyName: r.pharmacy_name,
        city: r.city,
        address: r.address,
        ownerFullName: r.owner_full_name,
        email: r.email,
        phone: r.phone,
        licenseNumber: r.license_number,
        plan: r.plan,
        message: r.message,
        status: r.status,
        createdAt: r.created_at.toISOString(),
        decidedAt: r.decided_at?.toISOString() ?? null,
        decidedByName: r.decided_by_name,
        decisionReason: r.decision_reason,
        activatedAt: r.activated_at?.toISOString() ?? null,
        tenantId: r.tenant_id,
      }));
    });
  }

  /** Lit une demande sous verrou et refuse une décision qui n'a plus lieu d'être. */
  private async lockSignup(client: PoolClient, id: string, action: SignupAction) {
    const { rows } = await client.query<{ status: SignupStatus; email: string }>(
      'SELECT status, email FROM signup_requests WHERE id = $1 FOR UPDATE',
      [id],
    );
    const request = rows[0];
    if (!request) throw new NotFoundError('Demande introuvable');
    if (!signupActionAllowed(action, request.status)) {
      throw new ConflictError(
        `Décision impossible : la demande est au statut « ${SIGNUP_STATUS_LABELS[request.status]} »`,
      );
    }
    return request;
  }

  /**
   * Prise en charge, demande d'informations ou refus. Le demandeur est prévenu par e-mail quand un
   * motif lui est destiné ; `emailSent` dit à l'administrateur s'il doit l'appeler.
   */
  async decide(
    admin: PlatformAuthContext,
    id: string,
    action: 'review' | 'request_info' | 'reject',
    reason: string | null,
  ): Promise<{ emailSent: boolean }> {
    const to = SIGNUP_ACTIONS[action].to;
    const email = await this.db.withPlatform(async (client) => {
      const request = await this.lockSignup(client, id, action);
      const final = action === 'reject';
      await client.query(
        `UPDATE signup_requests SET status = $2, decision_reason = $3, decided_at = $4,
           decided_by = $5
         WHERE id = $1`,
        [id, to, reason, final ? new Date(Date.now()) : null, final ? admin.adminId : null],
      );
      await this.auth.audit(
        client,
        admin.adminId,
        `signup.${to}`,
        id,
        { from: request.status, ...(reason ? { reason } : {}) },
        admin.ip,
      );
      return request.email;
    });
    if (action === 'review') return { emailSent: false };
    const emailSent = await this.mail.send(
      action === 'reject'
        ? {
            to: email,
            subject: 'Votre demande d’inscription à PHARVO',
            lines: [
              'Votre demande d’inscription n’a pas été acceptée.',
              `Motif : ${reason}`,
              'Si vous pensez qu’il s’agit d’une erreur, contactez l’équipe PHARVO.',
            ],
          }
        : {
            to: email,
            subject: 'Votre inscription à PHARVO : informations à compléter',
            lines: [
              'Nous avons besoin d’une précision pour valider votre officine.',
              `Information demandée : ${reason}`,
              'Transmettez-la à l’équipe PHARVO : votre demande reprendra là où elle en est, sans nouvelle inscription.',
            ],
          },
    );
    return { emailSent };
  }

  /**
   * Valide une demande : le responsable reçoit un lien pour créer son compte. L'officine, le
   * titulaire et l'essai ne sont créés qu'à ce moment (ActivationService). Le lien n'est jamais
   * montré à l'administrateur : seul le propriétaire de l'adresse peut activer.
   */
  async approve(admin: PlatformAuthContext, id: string): Promise<{ emailSent: boolean }> {
    this.mail.assertConfigured();
    const issued = await this.db.withPlatform(async (client) => {
      const request = await this.lockSignup(client, id, 'approve');
      const used = await client.query('SELECT 1 FROM users WHERE email = $1', [request.email]);
      if (used.rowCount) {
        throw new ConflictError('Cette adresse e-mail est déjà celle d’un compte PHARVO');
      }
      await client.query(
        `UPDATE signup_requests SET status = 'approved', decided_at = $2, decided_by = $3,
           decision_reason = NULL
         WHERE id = $1`,
        [id, new Date(Date.now()), admin.adminId],
      );
      await this.auth.audit(
        client,
        admin.adminId,
        'signup.approved',
        id,
        { from: request.status },
        admin.ip,
      );
      return this.issueActivation(client, id, request.email);
    });
    return { emailSent: await this.sendActivation(issued) };
  }

  async resendActivation(admin: PlatformAuthContext, id: string): Promise<{ emailSent: boolean }> {
    this.mail.assertConfigured();
    const issued = await this.db.withPlatform(async (client) => {
      const { rows } = await client.query<{ email: string }>(
        `SELECT email FROM signup_requests
         WHERE id = $1 AND status = 'approved' AND activated_at IS NULL FOR UPDATE`,
        [id],
      );
      if (!rows[0]) throw new ConflictError('Cette demande n’est pas en attente d’activation');
      await this.auth.audit(client, admin.adminId, 'signup.link_resent', id, {}, admin.ip);
      return this.issueActivation(client, id, rows[0].email);
    });
    return { emailSent: await this.sendActivation(issued) };
  }

  private async issueActivation(client: PoolClient, signupId: string, email: string) {
    const token = await this.tokens.issueWith(client, { purpose: 'activation', email, signupId });
    return { email, token };
  }

  private sendActivation({ email, token }: { email: string; token: string }): Promise<boolean> {
    return this.mail.send({
      to: email,
      subject: 'Votre officine est validée : activez votre compte PHARVO',
      lines: [
        'Bonne nouvelle : votre officine est validée.',
        'Il vous reste une étape : choisir votre mot de passe. Vous vous connecterez ensuite avec cette adresse e-mail.',
        `Le lien est valable 48 heures et ne sert qu’une fois. Votre essai gratuit de ${TRIAL_DAYS} jours commence à l’activation.`,
      ],
      action: { label: 'Activer mon compte', url: backofficeLink('activation', token) },
    });
  }

  /** Toutes les décisions sur une demande, de la plus récente à la plus ancienne. */
  async signupHistory(id: string) {
    return this.db.withPlatform(async (client) => {
      const { rows } = await client.query<{
        event: string;
        detail: { from?: SignupStatus; reason?: string };
        created_at: Date;
        admin_name: string | null;
      }>(
        `SELECT p.event, p.detail, p.created_at, a.full_name AS admin_name
         FROM platform_audit p LEFT JOIN platform_admins a ON a.id = p.admin_id
         WHERE p.target_id = $1 AND p.event LIKE 'signup.%'
         ORDER BY p.id DESC LIMIT 100`,
        [id],
      );
      return rows.map((r) => ({
        event: r.event,
        reason: r.detail.reason ?? null,
        createdAt: r.created_at.toISOString(),
        adminName: r.admin_name,
      }));
    });
  }

  async listTenants(): Promise<TenantAdminView[]> {
    return this.db.withPlatform(async (client) => {
      const { rows } = await client.query<{
        id: string;
        name: string;
        created_at: Date;
        owner_name: string | null;
        owner_login: string | null;
        active_devices: string;
        last_activity_at: Date | null;
        plan: PlanKey | null;
        status: SubscriptionStatus | null;
        trial_ends_at: Date | null;
        paid_until: string | null;
      }>(
        `SELECT t.id, t.name, t.created_at,
           (SELECT u.full_name FROM users u WHERE u.tenant_id = t.id AND u.is_owner
              ORDER BY u.created_at LIMIT 1) AS owner_name,
           (SELECT u.login FROM users u WHERE u.tenant_id = t.id AND u.is_owner
              ORDER BY u.created_at LIMIT 1) AS owner_login,
           (SELECT count(*) FROM devices d WHERE d.tenant_id = t.id AND d.status = 'active')
              AS active_devices,
           (SELECT max(s.last_seen_at) FROM auth_sessions s WHERE s.tenant_id = t.id)
              AS last_activity_at,
           sub.plan, sub.status, sub.trial_ends_at, sub.paid_until
         FROM tenants t LEFT JOIN subscriptions sub ON sub.tenant_id = t.id
         ORDER BY t.created_at DESC`,
      );
      const now = new Date(Date.now());
      return rows.map((r) => {
        const state =
          r.plan && r.status
            ? {
                plan: r.plan,
                status: r.status,
                trialEndsAt: r.trial_ends_at?.toISOString() ?? null,
                paidUntil: r.paid_until,
              }
            : null;
        return {
          id: r.id,
          name: r.name,
          createdAt: r.created_at.toISOString(),
          ownerName: r.owner_name,
          ownerLogin: r.owner_login,
          activeDevices: Number(r.active_devices),
          lastActivityAt: r.last_activity_at?.toISOString() ?? null,
          subscription: state ? { ...state, access: subscriptionAccess(state, now) } : null,
        };
      });
    });
  }

  async subscriptionHistory(tenantId: string) {
    return this.db.withPlatform(async (client) => {
      const { rows } = await client.query<{
        event: string;
        detail: Record<string, unknown>;
        created_at: Date;
        admin_name: string | null;
      }>(
        `SELECT e.event, e.detail, e.created_at, a.full_name AS admin_name
         FROM subscription_events e LEFT JOIN platform_admins a ON a.id = e.admin_id
         WHERE e.tenant_id = $1 ORDER BY e.created_at DESC LIMIT 100`,
        [tenantId],
      );
      return rows.map((r) => ({
        event: r.event,
        detail: r.detail,
        createdAt: r.created_at.toISOString(),
        adminName: r.admin_name,
      }));
    });
  }

  async act(admin: PlatformAuthContext, tenantId: string, input: SubscriptionAction) {
    await this.db.withPlatform(async (client) => {
      const tenant = await client.query('SELECT 1 FROM tenants WHERE id = $1', [tenantId]);
      if (!tenant.rowCount) throw new NotFoundError('Officine introuvable');
      const { rows } = await client.query<{
        plan: PlanKey;
        status: SubscriptionStatus;
        trial_ends_at: Date | null;
        resume_status: 'trial' | 'active' | null;
      }>(
        'SELECT plan, status, trial_ends_at, resume_status FROM subscriptions WHERE tenant_id = $1 FOR UPDATE',
        [tenantId],
      );
      const sub = rows[0] ?? null;
      const now = Date.now();
      let detail: Record<string, unknown>;

      switch (input.action) {
        case 'extend_trial': {
          if (!sub || sub.status !== 'trial') {
            throw new ValidationError('Seul un essai en cours ou terminé peut être prolongé');
          }
          const base = Math.max(now, sub.trial_ends_at?.getTime() ?? now);
          const ends = new Date(base + input.days * DAY_MS);
          await client.query(
            `UPDATE subscriptions SET trial_ends_at = $2, updated_at = now() WHERE tenant_id = $1`,
            [tenantId, ends],
          );
          detail = { days: input.days, trialEndsAt: ends, reason: input.reason };
          break;
        }
        case 'activate': {
          const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Dakar' }).format(
            new Date(now),
          );
          if (input.paidUntil < today) {
            throw new ValidationError('La date de fin doit être aujourd’hui ou plus tard');
          }
          await client.query(
            `INSERT INTO subscriptions (tenant_id, plan, status, paid_until)
             VALUES ($1, $2, 'active', $3)
             ON CONFLICT (tenant_id) DO UPDATE SET plan = $2, status = 'active', paid_until = $3,
               resume_status = NULL, updated_at = now()`,
            [tenantId, input.plan, input.paidUntil],
          );
          detail = {
            plan: input.plan,
            paidUntil: input.paidUntil,
            paymentRef: input.paymentRef,
            amountXof: input.amountXof,
          };
          break;
        }
        case 'suspend': {
          if (!sub) throw new ValidationError('Cette officine n’a pas encore d’abonnement');
          if (sub.status === 'suspended') throw new ConflictError('Officine déjà suspendue');
          await client.query(
            `UPDATE subscriptions SET status = 'suspended', resume_status = $2, updated_at = now()
             WHERE tenant_id = $1`,
            [tenantId, sub.status],
          );
          detail = { reason: input.reason };
          break;
        }
        case 'resume': {
          if (!sub || sub.status !== 'suspended') throw new ConflictError('Officine non suspendue');
          await client.query(
            `UPDATE subscriptions SET status = coalesce(resume_status, 'active'),
               resume_status = NULL, updated_at = now()
             WHERE tenant_id = $1`,
            [tenantId],
          );
          detail = { reason: input.reason };
          break;
        }
      }
      await client.query(
        `INSERT INTO subscription_events (tenant_id, admin_id, event, detail)
         VALUES ($1, $2, $3, $4)`,
        [tenantId, admin.adminId, `subscription.${input.action}`, JSON.stringify(detail)],
      );
      await this.auth.audit(
        client,
        admin.adminId,
        `subscription.${input.action}`,
        tenantId,
        detail,
        admin.ip,
      );
    });
    const all = await this.listTenants();
    return all.find((t) => t.id === tenantId)!;
  }
}
