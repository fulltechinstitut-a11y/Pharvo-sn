import { Injectable } from '@nestjs/common';
import {
  subscriptionAccess,
  TRIAL_DAYS,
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
import { BootstrapService } from '../identity/bootstrap.service';
import { PlatformAuthService, type PlatformAuthContext } from './platform-auth.service';

/** Demandes publiques acceptées par adresse IP et par heure (anti-abus simple). */
const SIGNUPS_PER_IP_PER_HOUR = 5;
const DAY_MS = 86_400_000;

export interface SignupView {
  id: string;
  pharmacyName: string;
  city: string;
  address: string | null;
  ownerFullName: string;
  email: string;
  phone: string;
  ownerLogin: string;
  plan: PlanKey;
  message: string | null;
  status: SignupStatus;
  createdAt: string;
  decidedAt: string | null;
  decidedByName: string | null;
  decisionReason: string | null;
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

/** Identifiants remis au titulaire après validation : affichés une seule fois. */
export interface ApprovalResult {
  tenantId: string;
  ownerLogin: string;
  temporaryPassword: string;
  deviceId: string;
  deviceSecret: string;
  trialEndsAt: string;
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
    private readonly bootstrap: BootstrapService,
  ) {}

  async submitSignup(input: SignupInput, meta: RequestMeta): Promise<{ id: string }> {
    // Champ piège rempli : réponse identique, rien n'est enregistré.
    if (input.website) return { id: '00000000-0000-4000-8000-000000000000' };
    return this.db.withPlatform(async (client) => {
      if (meta.ip) {
        const { rows } = await client.query<{ n: string }>(
          `SELECT count(*) AS n FROM signup_requests
           WHERE ip = $1 AND created_at > now() - interval '1 hour'`,
          [meta.ip],
        );
        if (Number(rows[0]!.n) >= SIGNUPS_PER_IP_PER_HOUR) {
          throw new ConflictError('Trop de demandes envoyées. Réessayez plus tard.');
        }
      }
      const pending = await client.query(
        `SELECT 1 FROM signup_requests WHERE email = $1 AND status = 'pending'`,
        [input.email],
      );
      if (pending.rowCount) {
        throw new ConflictError(
          'Une demande est déjà en cours pour cette adresse e-mail. L’équipe PHARVO vous contactera.',
        );
      }
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO signup_requests (pharmacy_name, city, address, owner_full_name, email, phone,
           owner_login, plan, message, ip)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [
          input.pharmacyName,
          input.city,
          input.address,
          input.ownerFullName,
          input.email,
          input.phone,
          input.ownerLogin,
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
      return { id: rows[0]!.id };
    });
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
        owner_login: string;
        plan: PlanKey;
        message: string | null;
        status: SignupStatus;
        created_at: Date;
        decided_at: Date | null;
        decided_by_name: string | null;
        decision_reason: string | null;
        tenant_id: string | null;
      }>(
        `SELECT r.*, a.full_name AS decided_by_name
         FROM signup_requests r LEFT JOIN platform_admins a ON a.id = r.decided_by
         ${status ? 'WHERE r.status = $1' : ''}
         ORDER BY (r.status = 'pending') DESC, r.created_at DESC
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
        ownerLogin: r.owner_login,
        plan: r.plan,
        message: r.message,
        // Une demande « réservée » par une validation en cours reste affichée en attente.
        status: r.status,
        createdAt: r.created_at.toISOString(),
        decidedAt: r.status === 'pending' ? null : (r.decided_at?.toISOString() ?? null),
        decidedByName: r.status === 'pending' ? null : r.decided_by_name,
        decisionReason: r.decision_reason,
        tenantId: r.tenant_id,
      }));
    });
  }

  /**
   * Valide une demande : crée l'officine, le compte titulaire, le premier poste et l'essai.
   * La demande est d'abord réservée (deux validations simultanées ne créent pas deux officines).
   */
  async approve(
    admin: PlatformAuthContext,
    id: string,
    ownerLogin: string | undefined,
  ): Promise<ApprovalResult> {
    const request = await this.db.withPlatform(async (client) => {
      const { rows } = await client.query<{
        pharmacy_name: string;
        owner_full_name: string;
        owner_login: string;
        plan: PlanKey;
      }>(
        `UPDATE signup_requests SET decided_at = now(), decided_by = $2
         WHERE id = $1 AND status = 'pending' AND decided_at IS NULL
         RETURNING pharmacy_name, owner_full_name, owner_login, plan`,
        [id, admin.adminId],
      );
      return rows[0] ?? null;
    });
    if (!request)
      throw new ConflictError('Demande introuvable, déjà traitée ou en cours de validation');

    let created;
    try {
      created = await this.bootstrap.bootstrap({
        pharmacyName: request.pharmacy_name,
        ownerFullName: request.owner_full_name,
        ownerLogin: ownerLogin ?? request.owner_login,
      });
    } catch (err) {
      await this.db.withPlatform((client) =>
        client.query(
          `UPDATE signup_requests SET decided_at = NULL, decided_by = NULL
           WHERE id = $1 AND status = 'pending'`,
          [id],
        ),
      );
      throw err;
    }

    const trialEndsAt = new Date(Date.now() + TRIAL_DAYS * DAY_MS);
    await this.db.withPlatform(async (client) => {
      await client.query(
        `UPDATE signup_requests SET status = 'approved', tenant_id = $2, decided_at = now(),
           owner_login = $3
         WHERE id = $1`,
        [id, created.tenantId, created.owner.login],
      );
      await client.query(
        `INSERT INTO subscriptions (tenant_id, plan, status, trial_ends_at)
         VALUES ($1, $2, 'trial', $3)`,
        [created.tenantId, request.plan, trialEndsAt],
      );
      await client.query(
        `INSERT INTO subscription_events (tenant_id, admin_id, event, detail)
         VALUES ($1, $2, 'trial.started', $3)`,
        [
          created.tenantId,
          admin.adminId,
          JSON.stringify({ plan: request.plan, trialEndsAt, signupId: id }),
        ],
      );
      await this.auth.audit(
        client,
        admin.adminId,
        'signup.approved',
        id,
        { tenantId: created.tenantId },
        admin.ip,
      );
    });
    return {
      tenantId: created.tenantId,
      ownerLogin: created.owner.login,
      temporaryPassword: created.owner.temporaryPassword,
      deviceId: created.device.id,
      deviceSecret: created.device.secret,
      trialEndsAt: trialEndsAt.toISOString(),
    };
  }

  async reject(admin: PlatformAuthContext, id: string, reason: string): Promise<void> {
    await this.db.withPlatform(async (client) => {
      const res = await client.query(
        `UPDATE signup_requests SET status = 'rejected', decided_at = now(), decided_by = $2,
           decision_reason = $3
         WHERE id = $1 AND status = 'pending' AND decided_at IS NULL`,
        [id, admin.adminId, reason],
      );
      if (!res.rowCount) throw new ConflictError('Demande introuvable ou déjà traitée');
      await this.auth.audit(client, admin.adminId, 'signup.rejected', id, { reason }, admin.ip);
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
