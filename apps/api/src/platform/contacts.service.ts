import { Injectable } from '@nestjs/common';
import {
  DEFAULT_PUBLIC_CONTACTS,
  publicContactsSchema,
  type PublicContacts,
  type PublicContactsView,
} from '@pharvo/domain';
import { DatabaseService } from '../database/database.service';
import { PlatformAuthService, type PlatformAuthContext } from './platform-auth.service';

/**
 * Coordonnées publiques de l'équipe PHARVO : lues par le site vitrine et les écrans publics,
 * modifiées par l'équipe PHARVO dans l'espace d'administration (chaque modification est
 * tracée dans platform_audit avec l'état avant / après).
 */
@Injectable()
export class ContactsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly auth: PlatformAuthService,
  ) {}

  async get(): Promise<PublicContactsView> {
    return this.db.withPlatform(async (client) => {
      const { rows } = await client.query<{ contacts: unknown; updated_at: Date }>(
        `SELECT contacts, updated_at FROM platform_contacts WHERE id`,
      );
      const row = rows[0];
      if (!row) return { ...DEFAULT_PUBLIC_CONTACTS, configured: false, updatedAt: null };
      // Une valeur enregistrée devenue invalide (schéma élargi plus tard) retombe sur les défauts.
      const parsed = publicContactsSchema.safeParse(row.contacts);
      return {
        ...(parsed.success ? parsed.data : DEFAULT_PUBLIC_CONTACTS),
        configured: parsed.success,
        updatedAt: row.updated_at.toISOString(),
      };
    });
  }

  async save(admin: PlatformAuthContext, input: PublicContacts): Promise<PublicContactsView> {
    const before = await this.get();
    await this.db.withPlatform(async (client) => {
      await client.query(
        `INSERT INTO platform_contacts (id, contacts, updated_by, updated_at)
         VALUES (true, $1, $2, now())
         ON CONFLICT (id) DO UPDATE
           SET contacts = EXCLUDED.contacts, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [JSON.stringify(input), admin.adminId],
      );
      await this.auth.audit(
        client,
        admin.adminId,
        'contacts.updated',
        null,
        { before: publicContactsSchema.strip().parse(before), after: input },
        admin.ip,
      );
    });
    return this.get();
  }
}
