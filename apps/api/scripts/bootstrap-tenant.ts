/**
 * Amorce une officine : officine, compte titulaire, premier poste back-office.
 * Usage : pnpm tenant:bootstrap --name "Pharmacie X" --owner-name "Awa Diop" --owner-login awa.diop
 * Les identifiants sont affichés une seule fois : les transmettre au titulaire par un canal sûr.
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { parseArgs } from 'node:util';
import { AppModule } from '../src/app.module';
import { BootstrapService } from '../src/identity/bootstrap.service';

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      name: { type: 'string' },
      'owner-name': { type: 'string' },
      'owner-login': { type: 'string' },
    },
  });
  if (!values.name || !values['owner-name'] || !values['owner-login']) {
    throw new Error(
      'Usage : --name <officine> --owner-name <nom complet> --owner-login <identifiant>',
    );
  }
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const result = await app.get(BootstrapService).bootstrap({
      pharmacyName: values.name,
      ownerFullName: values['owner-name'],
      ownerLogin: values['owner-login'],
    });
    console.log(JSON.stringify(result, null, 2));
    console.log(
      '\nÀ la première connexion, le titulaire active la double authentification puis change son mot de passe.',
    );
  } finally {
    await app.close();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
