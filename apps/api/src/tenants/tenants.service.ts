import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

export interface Tenant {
  id: string;
  name: string;
  timezone: string;
}

@Injectable()
export class TenantsService {
  constructor(private readonly db: DatabaseService) {}

  /** Crée une officine et l'origine de sa chaîne de journal (opération de plateforme). */
  async create(name: string, timezone = 'Africa/Dakar'): Promise<Tenant> {
    return this.db.withPlatform(async (client) => {
      const { rows } = await client.query<Tenant>(
        'INSERT INTO tenants (name, timezone) VALUES ($1, $2) RETURNING id, name, timezone',
        [name, timezone],
      );
      const tenant = rows[0]!;
      await client.query('INSERT INTO tenant_chain_heads (tenant_id) VALUES ($1)', [tenant.id]);
      return tenant;
    });
  }
}
