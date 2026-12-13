/**
 * Sauvegarde chiffrée de chaque officine (S12, 3e lot ; ADR-0030).
 *
 *   DATABASE_URL=… BACKUP_KEY=… pnpm --filter @pharvo/api db:backup [--tenant <id>] [--out <dossier>]
 *
 * Un fichier `<officine>.pharvo` par officine (AES-256-GCM, clé BACKUP_KEY de 32 octets en
 * base64), plus `manifest.json` : empreinte SHA-256 de chaque fichier, nombre de lignes et
 * d'opérations du journal. Rien d'autre n'est affiché : ni nom, ni donnée.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from 'pg';
import { pgConfigFromEnv } from '../src/database/pg-config';
import {
  backupKey,
  encryptDump,
  exportTenant,
  sha256,
  summarize,
} from '../src/backup/tenant-backup';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

async function main(): Promise<void> {
  const config = pgConfigFromEnv();
  if (!config) throw new Error('DATABASE_URL manquant');
  const key = backupKey(process.env.BACKUP_KEY);
  const out = arg('out') ?? join('backups', new Date().toISOString().slice(0, 10));
  await mkdir(out, { recursive: true });
  const client = new Client(config);
  await client.connect();
  const started = Date.now();
  const manifest: Record<string, unknown>[] = [];
  try {
    const only = arg('tenant');
    const ids = only
      ? [only]
      : (await client.query<{ id: string }>('SELECT id FROM tenants ORDER BY created_at')).rows.map(
          (r) => r.id,
        );
    for (const id of ids) {
      const t0 = Date.now();
      const dump = await exportTenant(client, id);
      const file = encryptDump(dump, key);
      const name = `${id}.pharvo`;
      await writeFile(join(out, name), file);
      const s = summarize(dump);
      manifest.push({
        tenantId: id,
        file: name,
        sha256: sha256(file),
        bytes: file.length,
        exportedAt: dump.exportedAt,
        migrations: dump.migrations.at(-1),
        ...s,
      });
      console.log(
        `✔ ${id} — ${s.rows} lignes, ${s.operations} opérations, ${(file.length / 1024).toFixed(0)} Ko, ${Date.now() - t0} ms`,
      );
    }
    await writeFile(
      join(out, 'manifest.json'),
      JSON.stringify({ createdAt: new Date().toISOString(), tenants: manifest }, null, 2),
    );
    console.log(`${ids.length} officine(s) sauvegardée(s) en ${Date.now() - started} ms → ${out}`);
  } finally {
    await client.end();
  }
}

main().catch((err: unknown) => {
  console.error((err as Error).message);
  process.exit(1);
});
