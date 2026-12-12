/**
 * Restauration d'une officine depuis une sauvegarde chiffrée (S12, 3e lot ; ADR-0030).
 * Procédure complète : docs/exploitation.md, § Restauration.
 *
 *   Vérifier un fichier, sans rien écrire :
 *     BACKUP_KEY=… pnpm --filter @pharvo/api db:restore --file <fichier.pharvo>
 *
 *   Restaurer (base cible : DATABASE_URL, au même niveau de migrations que la sauvegarde) :
 *     DATABASE_URL=… BACKUP_KEY=… pnpm --filter @pharvo/api db:restore --file <fichier.pharvo> \
 *       --confirm <identifiant de l'officine> [--replace]
 *
 * `--confirm` doit répéter l'identifiant de l'officine : rien n'est écrit sans lui. `--replace`
 * efface d'abord l'officine si elle existe encore dans la base cible. Tout se fait dans une seule
 * transaction ; la chaîne du journal est ensuite vérifiée.
 */
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { decryptDump, backupKey, restoreTenant, summarize } from '../src/backup/tenant-backup';
import { DatabaseService } from '../src/database/database.service';
import { pgConfigFromEnv } from '../src/database/pg-config';
import { JournalService } from '../src/journal/journal.service';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

async function main(): Promise<void> {
  const path = arg('file');
  if (!path) throw new Error('--file <fichier.pharvo> manquant');
  const started = Date.now();
  const dump = decryptDump(await readFile(path), backupKey(process.env.BACKUP_KEY));
  const s = summarize(dump);
  console.log(
    `Sauvegarde valide : officine ${dump.tenantId}, du ${dump.exportedAt}, ${s.tables} tables, ${s.rows} lignes, ${s.operations} opérations ; schéma ${dump.migrations.at(-1)}.`,
  );
  const confirm = arg('confirm');
  if (!confirm) {
    console.log('Vérification seule (ajouter --confirm <identifiant> pour restaurer).');
    return;
  }
  if (confirm !== dump.tenantId) {
    throw new Error('--confirm ne correspond pas à l’officine de la sauvegarde : rien n’est écrit');
  }
  const config = pgConfigFromEnv();
  if (!config) throw new Error('DATABASE_URL manquant');
  const client = new Client(config);
  await client.connect();
  try {
    await restoreTenant(client, dump, { replace: process.argv.includes('--replace') });
  } finally {
    await client.end();
  }
  const db = new DatabaseService();
  try {
    const chain = await new JournalService(db).verify(dump.tenantId);
    if (!chain.ok || chain.count !== s.operations) {
      throw new Error(
        `Journal à vérifier : ${chain.count} opérations, rupture à la n° ${chain.brokenAtSeq ?? '—'}`,
      );
    }
    console.log(
      `✔ Officine restaurée : ${s.rows} lignes, journal intact (${chain.count} opérations), en ${((Date.now() - started) / 1000).toFixed(1)} s.`,
    );
    console.log('Les sessions ne sont pas restaurées : chacun se reconnecte.');
  } finally {
    await db.onModuleDestroy();
  }
}

main().catch((err: unknown) => {
  console.error((err as Error).message);
  process.exit(1);
});
