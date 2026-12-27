import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { PoolClient } from 'pg';
import { vi } from 'vitest';
import { DatabaseService } from '../src/database/database.service';
import { UsersService } from '../src/identity/users.service';

/**
 * Les tests métier se connectent avec les mots de passe donnés à la création des comptes. Le
 * serveur les refuse tant qu'ils sont provisoires (ADR-0032) : on simule ici leur remplacement par
 * chaque personne. Les logins de `except` gardent leur mot de passe provisoire.
 */
export function acceptGivenPasswords(app: NestFastifyApplication, except: string[] = []): void {
  const users = app.get(UsersService);
  const db = app.get(DatabaseService);
  const createWith = users.createWith.bind(users);
  vi.spyOn(users, 'createWith').mockImplementation(async (actor, input, client) => {
    const user = await createWith(actor, input, client);
    if (except.includes(user.login)) return user;
    const accept = (c: PoolClient) =>
      c.query('UPDATE users SET must_change_password = false WHERE id = $1', [user.id]);
    await (client ? accept(client) : db.withTenant(actor.tenantId, accept));
    return user;
  });
}
