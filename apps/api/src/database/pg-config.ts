import { readFileSync } from 'node:fs';
import type { ClientConfig } from 'pg';

/** Paramètres TLS de l'URL ignorés quand un certificat d'autorité est fourni explicitement. */
const SSL_URL_PARAMS = ['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'uselibpqcompat'];

/**
 * Configuration de connexion PostgreSQL à partir de l'environnement.
 *
 * - `DATABASE_URL` : chaîne de connexion (obligatoire).
 * - `DATABASE_SSL_CA` : chemin du certificat d'autorité du serveur (ex. celui fourni par
 *   Supabase). S'il est présent, la connexion est chiffrée ET le certificat du serveur est
 *   vérifié ; les paramètres TLS de l'URL sont alors ignorés pour éviter qu'ils ne priment.
 *
 * On ne propose volontairement aucune option désactivant la vérification du certificat.
 */
export function pgConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ClientConfig | null {
  const url = env.DATABASE_URL;
  if (!url) return null;
  const caPath = env.DATABASE_SSL_CA;
  if (!caPath) return { connectionString: url };

  const parsed = new URL(url);
  for (const p of SSL_URL_PARAMS) parsed.searchParams.delete(p);
  return {
    connectionString: parsed.toString(),
    ssl: { ca: readFileSync(caPath, 'utf8'), rejectUnauthorized: true },
  };
}
