import { Injectable } from '@nestjs/common';
import {
  loginFromName,
  TRIAL_DAYS,
  type ActivationInput,
  type PlanKey,
  type SignupStatus,
} from '@pharvo/domain';
import { LinkInvalidError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import type { OpenedAccess } from '../identity/account.service';
import { AuthService } from '../identity/auth.service';
import type { RequestMeta } from '../identity/auth.types';
import { BootstrapService } from '../identity/bootstrap.service';
import { assertPasswordPolicy } from '../identity/secrets';
import { TokensService } from '../identity/tokens.service';
import { PlatformAuthService } from './platform-auth.service';

const DAY_MS = 86_400_000;

/**
 * Activation du compte d'une officine validée (ADR-0032). Le lien reçu par e-mail prouve
 * l'adresse ; l'officine, l'adresse et le forfait viennent de la demande en base, jamais du
 * navigateur. L'officine, son titulaire et l'essai naissent ensemble, dans une seule transaction.
 */
@Injectable()
export class ActivationService {
  constructor(
    private readonly db: DatabaseService,
    private readonly tokens: TokensService,
    private readonly bootstrap: BootstrapService,
    private readonly auth: AuthService,
    private readonly platformAuth: PlatformAuthService,
  ) {}

  async preview(token: string) {
    return this.db.withPlatform(async (client) => {
      const t = await this.tokens.findWith(client, 'activation', token);
      const { rows } = await client.query<{ pharmacy_name: string; owner_full_name: string }>(
        'SELECT pharmacy_name, owner_full_name FROM signup_requests WHERE id = $1',
        [t.signup_id],
      );
      return {
        pharmacyName: rows[0]!.pharmacy_name,
        ownerFullName: rows[0]!.owner_full_name,
        email: t.email,
      };
    });
  }

  async activate(input: ActivationInput, meta: RequestMeta): Promise<OpenedAccess> {
    assertPasswordPolicy(input.password);
    return this.db.withPlatform(async (client) => {
      const t = await this.tokens.findWith(client, 'activation', input.token);
      const { rows } = await client.query<{
        id: string;
        pharmacy_name: string;
        plan: PlanKey;
        status: SignupStatus;
        activated_at: Date | null;
        decided_by: string;
      }>(
        `SELECT id, pharmacy_name, plan, status, activated_at, decided_by FROM signup_requests
         WHERE id = $1 FOR UPDATE`,
        [t.signup_id],
      );
      const request = rows[0];
      if (!request || request.status !== 'approved' || request.activated_at) {
        throw new LinkInvalidError('Cette officine n’est pas en attente d’activation');
      }
      await this.tokens.consumeWith(client, t.id);

      const created = await this.bootstrap.bootstrapWith(client, {
        pharmacyName: request.pharmacy_name,
        ownerFullName: `${input.firstName} ${input.lastName}`,
        ownerLogin: loginFromName(`${input.firstName} ${input.lastName}`),
        deviceName: input.deviceName,
        verified: {
          firstName: input.firstName,
          lastName: input.lastName,
          email: t.email,
          password: input.password,
        },
      });
      const now = Date.now();
      const trialEndsAt = new Date(now + TRIAL_DAYS * DAY_MS);
      await client.query(
        `UPDATE signup_requests SET tenant_id = $2, activated_at = $3, owner_login = $4
         WHERE id = $1`,
        [request.id, created.tenantId, new Date(now), created.owner.login],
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
          request.decided_by,
          JSON.stringify({ plan: request.plan, trialEndsAt, signupId: request.id }),
        ],
      );
      await this.platformAuth.audit(
        client,
        null,
        'signup.activated',
        request.id,
        { tenantId: created.tenantId },
        meta.ip,
      );
      const session = await this.db.asTenant(client, created.tenantId, (c) =>
        this.auth.openSessionWith(c, created.tenantId, created.owner.id, created.device.id, meta),
      );
      return { device: { id: created.device.id }, secret: created.device.secret, session };
    });
  }
}
