/**
 * Crée un compte de l'équipe PHARVO (espace d'administration).
 * Usage : pnpm platform:admin --email vous@exemple.com --name "Prénom Nom"
 * Mot de passe oublié : pnpm platform:admin --reset [--email vous@exemple.com]
 * Téléphone perdu aussi : ajouter --new-phone (la double authentification est à refaire).
 * Le mot de passe provisoire s'affiche une seule fois, dans votre terminal : à la première
 * connexion, il faut activer la double authentification puis choisir un nouveau mot de passe.
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { parseArgs } from 'node:util';
import { AppModule } from '../src/app.module';
import { PlatformAuthService } from '../src/platform/platform-auth.service';

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      email: { type: 'string' },
      name: { type: 'string' },
      reset: { type: 'boolean', default: false },
      'new-phone': { type: 'boolean', default: false },
    },
  });
  if (!values.reset && (!values.email || !values.name)) {
    throw new Error('Usage : --email <adresse> --name "<nom complet>", ou --reset');
  }
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const auth = app.get(PlatformAuthService);
    if (values.reset) {
      const r = await auth.resetAdmin(values.email ?? null, values['new-phone']);
      console.log(`\nMot de passe réinitialisé.`);
      console.log(`E-mail : ${r.email}`);
      console.log(`Mot de passe provisoire (affiché une seule fois) : ${r.temporaryPassword}`);
      console.log('Connexion : back-office, adresse /#/admin. Vous choisirez ensuite le vôtre.');
      return;
    }
    const { temporaryPassword } = await auth.createAdmin(values.email!, values.name!);
    console.log(`Compte créé pour ${values.email!.trim().toLowerCase()}.`);
    console.log(`Mot de passe provisoire (affiché une seule fois) : ${temporaryPassword}`);
    console.log(
      'Connexion : back-office, adresse /#/admin. Activez la double authentification, puis changez ce mot de passe.',
    );
  } finally {
    await app.close();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
