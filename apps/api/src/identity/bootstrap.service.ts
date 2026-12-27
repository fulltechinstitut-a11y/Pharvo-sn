import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { RolesService } from '../access/roles.service';
import { randomToken } from '../common/crypto';
import { DatabaseService } from '../database/database.service';
import { TenantsService } from '../tenants/tenants.service';
import { DevicesService } from './devices.service';
import { UsersService } from './users.service';

export interface BootstrapInput {
  pharmacyName: string;
  ownerFullName: string;
  ownerLogin: string;
  deviceName?: string;
  /** Titulaire venu par un lien d'activation : son mot de passe et son adresse prouvée. */
  verified?: { firstName: string; lastName: string; email: string; password: string };
}

export interface BootstrapResult {
  tenantId: string;
  owner: { id: string; login: string; temporaryPassword: string };
  device: { id: string; secret: string };
}

/**
 * Amorçage d'une officine (opération de plateforme, hors API publique) :
 * officine, compte titulaire, premier poste back-office et copie des rôles modèles.
 * Les identifiants ne sont affichés qu'une seule fois.
 */
@Injectable()
export class BootstrapService {
  constructor(
    private readonly db: DatabaseService,
    private readonly tenants: TenantsService,
    private readonly users: UsersService,
    private readonly devices: DevicesService,
    private readonly roles: RolesService,
  ) {}

  bootstrap(input: BootstrapInput): Promise<BootstrapResult> {
    return this.db.withPlatform((client) => this.bootstrapWith(client, input));
  }

  /**
   * Même amorçage dans la transaction de plateforme de l'appelant : l'officine n'existe jamais à
   * moitié (sans titulaire, sans abonnement…).
   */
  async bootstrapWith(platform: PoolClient, input: BootstrapInput): Promise<BootstrapResult> {
    const tenant = await this.tenants.createWith(platform, input.pharmacyName);
    const actor = { tenantId: tenant.id, userId: randomUUID(), deviceId: randomUUID() };
    const temporaryPassword = `${randomToken(12)}A7`;

    return this.db.asTenant(platform, tenant.id, async (client) => {
      const owner = await this.users.createWith(
        actor,
        {
          id: actor.userId,
          fullName: input.ownerFullName,
          login: input.ownerLogin,
          password: input.verified?.password ?? temporaryPassword,
          isOwner: true,
          verified: input.verified,
        },
        client,
      );
      const { device, secret } = await this.devices.registerWith(
        client,
        actor,
        input.deviceName ?? 'Back-office principal',
        'backoffice',
        actor.deviceId,
      );
      await this.roles.seedTemplatesWith(client, actor);
      // Première caisse (ADR-0011) : le titulaire peut en ajouter depuis le back-office.
      await client.query(
        `INSERT INTO cash_drawers (tenant_id, name, created_by) VALUES ($1, 'Caisse 1', $2)`,
        [tenant.id, actor.userId],
      );
      return {
        tenantId: tenant.id,
        owner: {
          id: owner.id,
          login: owner.login,
          temporaryPassword: input.verified ? '' : temporaryPassword,
        },
        device: { id: device.id, secret },
      };
    });
  }
}
