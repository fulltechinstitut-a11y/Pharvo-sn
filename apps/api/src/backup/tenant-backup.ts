/**
 * Sauvegarde et restauration d'une officine (S12, 3e lot ; ADR-0030).
 *
 * Export logique de toutes les lignes d'une officine (journal compris), restaurable seul sans
 * toucher aux autres officines, chiffré (AES-256-GCM) après compression. La restauration
 * réinsère les lignes telles quelles, dans l'ordre des clés étrangères : la chaîne de hachage du
 * journal est donc vérifiable à l'identique après coup.
 *
 * Ces fonctions s'exécutent avec le rôle propriétaire des tables (celui des migrations), jamais
 * avec le rôle de l'application. Chaque requête filtre explicitement sur l'officine, et la
 * variable d'officine est posée pour les politiques d'isolement (FORCE ROW LEVEL SECURITY).
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { ClientBase } from 'pg';

export const BACKUP_FORMAT = 'pharvo-tenant-backup';
export const BACKUP_VERSION = 1;
const MAGIC = Buffer.from('PHARVOBK1\n');
const CHUNK = 500;
const LOCK_ATTEMPTS = 300;

/**
 * Tables jamais exportées : sessions, liens reçus par e-mail et appareils de confiance. Après une
 * restauration, tout le monde se reconnecte et aucun ancien accès n'est ranimé.
 */
const EXCLUDED = new Set(['auth_sessions', 'account_tokens', 'trusted_devices']);

export interface TenantDump {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  tenantId: string;
  exportedAt: string;
  /** Migrations appliquées sur la base d'origine : la base cible doit avoir exactement les mêmes. */
  migrations: string[];
  /** Ordre d'insertion (clés étrangères d'abord). */
  order: string[];
  tables: Record<string, unknown[]>;
  /** Comptes d'administrateurs de plateforme cités par l'officine (décisions d'abonnement). */
  platformAdmins: unknown[];
}

export interface DumpSummary {
  tables: number;
  rows: number;
  operations: number;
}

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;

export function summarize(dump: TenantDump): DumpSummary {
  return {
    tables: Object.keys(dump.tables).length,
    rows: Object.values(dump.tables).reduce((n, rows) => n + rows.length, 0),
    operations: dump.tables.operations?.length ?? 0,
  };
}

async function setTenant(client: ClientBase, tenantId: string) {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
}

/** Tables d'officine (colonne tenant_id), plus `tenants`, triées pour l'insertion. */
async function tenantTables(client: ClientBase): Promise<string[]> {
  const { rows: tables } = await client.query<{ t: string }>(
    `SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'
       AND (c.relname = 'tenants' OR EXISTS (
         SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id'
           AND NOT a.attisdropped))`,
  );
  const names = tables.map((r) => r.t).filter((t) => !EXCLUDED.has(t));
  const { rows: fks } = await client.query<{ t: string; ref: string }>(
    `SELECT cl.relname AS t, fr.relname AS ref FROM pg_constraint co
     JOIN pg_class cl ON cl.oid = co.conrelid JOIN pg_class fr ON fr.oid = co.confrelid
     JOIN pg_namespace n ON n.oid = cl.relnamespace
     WHERE co.contype = 'f' AND n.nspname = 'public'`,
  );
  const deps = new Map(names.map((n) => [n, new Set<string>()]));
  for (const f of fks) {
    if (f.t !== f.ref && deps.has(f.t) && deps.has(f.ref)) deps.get(f.t)!.add(f.ref);
  }
  const order: string[] = [];
  const state = new Map<string, 1 | 2>();
  const visit = (n: string, path: string[]) => {
    if (state.get(n) === 2) return;
    if (state.get(n) === 1)
      throw new Error(`Cycle de clés étrangères : ${[...path, n].join(' → ')}`);
    state.set(n, 1);
    for (const d of [...deps.get(n)!].sort()) visit(d, [...path, n]);
    state.set(n, 2);
    order.push(n);
  };
  for (const n of [...names].sort()) visit(n, []);
  return order;
}

/** Colonnes insérables (hors colonnes générées). */
async function insertableColumns(client: ClientBase, table: string): Promise<string[]> {
  const { rows } = await client.query<{ attname: string }>(
    `SELECT a.attname FROM pg_attribute a
     WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
       AND a.attgenerated = ''
     ORDER BY a.attnum`,
    [`public.${table}`],
  );
  return rows.map((r) => r.attname);
}

async function appliedMigrations(client: ClientBase): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>(
    'SELECT name FROM schema_migrations ORDER BY name',
  );
  return rows.map((r) => r.name);
}

/** Exporte toutes les lignes de l'officine, dans une transaction en lecture seule cohérente. */
export async function exportTenant(client: ClientBase, tenantId: string): Promise<TenantDump> {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await setTenant(client, tenantId);
    const exists = await client.query('SELECT 1 FROM tenants WHERE id = $1', [tenantId]);
    if (!exists.rowCount) throw new Error(`Officine introuvable : ${tenantId}`);
    const order = await tenantTables(client);
    const tables: Record<string, unknown[]> = {};
    for (const t of order) {
      const where = t === 'tenants' ? 'id = $1' : 'tenant_id = $1';
      // Le journal s'exporte dans l'ordre de la chaîne (liens vers des opérations antérieures).
      const orderBy = t === 'operations' ? 'ORDER BY x.seq' : '';
      const { rows } = await client.query<{ r: unknown }>(
        `SELECT to_jsonb(x) AS r FROM ${ident(t)} x WHERE ${where} ${orderBy}`,
        [tenantId],
      );
      tables[t] = rows.map((r) => r.r);
    }
    const { rows: admins } = await client.query<{ r: unknown }>(
      `SELECT to_jsonb(p) AS r FROM platform_admins p
       WHERE p.id IN (SELECT admin_id FROM subscription_events WHERE tenant_id = $1
                      UNION SELECT decided_by FROM signup_requests WHERE tenant_id = $1)`,
      [tenantId],
    );
    const dump: TenantDump = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      tenantId,
      exportedAt: new Date().toISOString(),
      migrations: await appliedMigrations(client),
      order,
      tables,
      platformAdmins: admins.map((a) => a.r),
    };
    await client.query('COMMIT');
    return dump;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

/**
 * Verrouille toutes les tables d'un coup, sans jamais attendre (NOWAIT) : si l'une est occupée,
 * tout est relâché et on réessaie un peu plus tard. N'attendant jamais en tenant un verrou, la
 * restauration ne peut pas provoquer d'interblocage avec les ventes en cours (ADR-0030).
 */
async function lockAllTables(client: ClientBase, tables: string[]) {
  const list = tables.map(ident).join(', ');
  for (let attempt = 1; ; attempt++) {
    await client.query('SAVEPOINT backup_lock');
    try {
      await client.query(`LOCK TABLE ${list} IN ACCESS EXCLUSIVE MODE NOWAIT`);
      await client.query('RELEASE SAVEPOINT backup_lock');
      return;
    } catch (err) {
      await client.query('ROLLBACK TO SAVEPOINT backup_lock');
      if ((err as { code?: string }).code !== '55P03' || attempt >= LOCK_ATTEMPTS) {
        if ((err as { code?: string }).code === '55P03') {
          throw new Error(
            'Base trop occupée pour restaurer maintenant : réessayer dans quelques minutes',
          );
        }
        throw err;
      }
      await new Promise((r) => setTimeout(r, 50 + Math.random() * 150));
    }
  }
}

/** Suspend ou rétablit les déclencheurs métier (pas les clés étrangères), dans la transaction. */
async function setUserTriggers(client: ClientBase, tables: string[], enable: boolean) {
  if (!enable) await lockAllTables(client, tables);
  for (const t of tables) {
    await client.query(`ALTER TABLE ${ident(t)} ${enable ? 'ENABLE' : 'DISABLE'} TRIGGER USER`);
  }
}

/**
 * Efface toutes les lignes de l'officine (ordre inverse des clés étrangères). Les déclencheurs
 * d'ajout seul sont suspendus le temps de la transaction de l'appelant : réservé à la
 * restauration (`--replace`) et aux tests.
 */
export async function eraseTenantWith(client: ClientBase, tenantId: string): Promise<void> {
  await setTenant(client, tenantId);
  const order = await tenantTables(client);
  const all = [...order, ...EXCLUDED];
  await setUserTriggers(client, all, false);
  for (const t of EXCLUDED) {
    await client.query(`DELETE FROM ${ident(t)} WHERE tenant_id = $1`, [tenantId]);
  }
  for (const t of [...order].reverse()) {
    await client.query(
      `DELETE FROM ${ident(t)} WHERE ${t === 'tenants' ? 'id' : 'tenant_id'} = $1`,
      [tenantId],
    );
  }
  await setUserTriggers(client, all, true);
}

export interface RestoreOptions {
  /** Efface d'abord l'officine si elle existe encore dans la base cible. */
  replace?: boolean;
}

/**
 * Restaure l'officine dans une seule transaction : tout ou rien. Refuse si les migrations de la
 * base cible diffèrent de celles de la sauvegarde, ou si l'officine existe déjà (sauf `replace`).
 */
export async function restoreTenant(
  client: ClientBase,
  dump: TenantDump,
  options: RestoreOptions = {},
): Promise<DumpSummary> {
  if (dump.format !== BACKUP_FORMAT || dump.version !== BACKUP_VERSION) {
    throw new Error('Fichier de sauvegarde inconnu');
  }
  await client.query('BEGIN');
  try {
    const target = await appliedMigrations(client);
    if (target.join('\n') !== dump.migrations.join('\n')) {
      const missing = dump.migrations.filter((m) => !target.includes(m));
      const extra = target.filter((m) => !dump.migrations.includes(m));
      throw new Error(
        `Schéma différent de celui de la sauvegarde (manquantes : ${missing.join(', ') || 'aucune'} ; en plus : ${extra.join(', ') || 'aucune'}). Restaurer sur une base au même niveau de migrations.`,
      );
    }
    await setTenant(client, dump.tenantId);
    const exists = await client.query('SELECT 1 FROM tenants WHERE id = $1', [dump.tenantId]);
    if (exists.rowCount) {
      if (!options.replace) {
        throw new Error(
          'Cette officine existe déjà dans la base cible (option --replace pour la remplacer)',
        );
      }
      await eraseTenantWith(client, dump.tenantId);
    }
    for (const admin of dump.platformAdmins) {
      await client.query(
        `INSERT INTO platform_admins SELECT * FROM jsonb_populate_record(NULL::platform_admins, $1)
         ON CONFLICT (id) DO NOTHING`,
        [JSON.stringify(admin)],
      );
    }
    // Les lignes ont été validées à leur écriture d'origine : les déclencheurs métier (gel,
    // réception figée, auto-validation…) sont suspendus le temps de la transaction ; les clés
    // étrangères restent contrôlées, et la chaîne du journal est vérifiée après coup.
    await setUserTriggers(client, dump.order, false);
    for (const t of dump.order) {
      const rows = dump.tables[t] ?? [];
      if (!rows.length) continue;
      const cols = (await insertableColumns(client, t)).map(ident).join(', ');
      for (let i = 0; i < rows.length; i += CHUNK) {
        await client.query(
          `INSERT INTO ${ident(t)} (${cols}) OVERRIDING SYSTEM VALUE
           SELECT ${cols} FROM jsonb_populate_recordset(NULL::${ident(t)}, $1)`,
          [JSON.stringify(rows.slice(i, i + CHUNK))],
        );
      }
    }
    await setUserTriggers(client, dump.order, true);
    // Séquences (identifiants numériques) : au-delà des identifiants restaurés.
    const { rows: seqs } = await client.query<{ t: string; c: string; s: string }>(
      `SELECT table_name AS t, column_name AS c,
              pg_get_serial_sequence(quote_ident(table_name), column_name) AS s
       FROM information_schema.columns
       WHERE table_schema = 'public' AND (column_default LIKE 'nextval%' OR is_identity = 'YES')`,
    );
    for (const s of seqs.filter((x) => x.s && dump.order.includes(x.t))) {
      await client.query(
        `SELECT setval($1, GREATEST((SELECT coalesce(max(${ident(s.c)}), 0) FROM ${ident(s.t)}),
                                    (SELECT last_value FROM ${s.s})))`,
        [s.s],
      );
    }
    await client.query('COMMIT');
    return summarize(dump);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

// --- Chiffrement ---------------------------------------------------------------------------------

/** Clé de 32 octets, en base64 (variable BACKUP_KEY). */
export function backupKey(raw: string | undefined): Buffer {
  const key = Buffer.from(raw ?? '', 'base64');
  if (key.length !== 32) {
    throw new Error('BACKUP_KEY doit être une clé de 32 octets encodée en base64');
  }
  return key;
}

/** Format : MAGIC | iv (12) | tag (16) | AES-256-GCM(gzip(JSON)). */
export function encryptDump(dump: TenantDump, key: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(MAGIC);
  const body = Buffer.concat([cipher.update(gzipSync(JSON.stringify(dump))), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]);
}

export function decryptDump(file: Buffer, key: Buffer): TenantDump {
  if (!file.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('Ce fichier n’est pas une sauvegarde PHARVO');
  }
  const iv = file.subarray(MAGIC.length, MAGIC.length + 12);
  const tag = file.subarray(MAGIC.length + 12, MAGIC.length + 28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(MAGIC);
  decipher.setAuthTag(tag);
  let plain: Buffer;
  try {
    plain = Buffer.concat([decipher.update(file.subarray(MAGIC.length + 28)), decipher.final()]);
  } catch {
    throw new Error('Déchiffrement impossible : mauvaise clé ou fichier altéré');
  }
  return JSON.parse(gunzipSync(plain).toString('utf8')) as TenantDump;
}

export const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
