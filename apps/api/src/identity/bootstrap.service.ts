import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { RolesService } from '../access/roles.service';
import { randomToken } from '../common/crypto';
import { DatabaseService } from '../database/database.service';
import { TenantsService } from '../tenants/tenants.service';
import { DevicesService } from './devices.service';
import { UsersService } from './users.service';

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

  async bootstrap(input: {
    pharmacyName: string;
    ownerFullName: string;
    ownerLogin: string;
    deviceName?: string;
  }): Promise<BootstrapResult> {
    const tenant = await this.tenants.create(input.pharmacyName);
    const actor = { tenantId: tenant.id, userId: randomUUID(), deviceId: randomUUID() };
    const temporaryPassword = `${randomToken(12)}A7`;

    return this.db.withTenant(tenant.id, async (client) => {
      const owner = await this.users.createWith(
        actor,
        {
          id: actor.userId,
          fullName: input.ownerFullName,
          login: input.ownerLogin,
          password: temporaryPassword,
          isOwner: true,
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
        owner: { id: owner.id, login: owner.login, temporaryPassword },
        device: { id: device.id, secret },
      };
    });
  }
}
