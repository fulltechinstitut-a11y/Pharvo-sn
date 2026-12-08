import { Injectable } from '@nestjs/common';
import {
  canonicalJson,
  chainHash,
  operationEnvelopeSchema,
  toJournalEntry,
  verifyChain,
  type JournalEntry,
  type OperationEnvelope,
} from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service';
import {
  IdempotencyConflictError,
  InvalidOperationError,
  TenantMismatchError,
} from './journal.errors';

export interface StoredOperation extends JournalEntry {
  prevHash: string;
  hash: string;
}

export interface AppendResult {
  operation: StoredOperation;
  /** Vrai si l'opération existait déjà (renvoi depuis un poste) : aucune nouvelle écriture. */
  duplicate: boolean;
}

export interface ChainVerification {
  ok: boolean;
  count: number;
  /** Rang de la première opération altérée ou manquante, null si la chaîne est intègre. */
  brokenAtSeq: number | null;
}

interface OperationRow {
  id: string;
  tenant_id: string;
  seq: string;
  type: string;
  author_id: string;
  device_id: string;
  cash_session_id: string | null;
  local_ts: Date;
  server_ts: Date;
  amount_xof: string | null;
  linked_operation_id: string | null;
  reason: string | null;
  payload: Record<string, unknown>;
  prev_hash: string;
  hash: string;
}

const COLUMNS = `id, tenant_id, seq, type, author_id, device_id, cash_session_id, local_ts,
  server_ts, amount_xof, linked_operation_id, reason, payload, prev_hash, hash`;

function fromRow(row: OperationRow): StoredOperation {
  return {
    ...toJournalEntry(
      {
        id: row.id,
        tenantId: row.tenant_id,
        type: row.type,
        authorId: row.author_id,
        deviceId: row.device_id,
        cashSessionId: row.cash_session_id,
        localTs: row.local_ts.toISOString(),
        amountXof: row.amount_xof === null ? null : Number(row.amount_xof),
        linkedOperationId: row.linked_operation_id,
        reason: row.reason,
        payload: row.payload,
      },
      Number(row.seq),
      row.server_ts,
    ),
    prevHash: row.prev_hash,
    hash: row.hash,
  };
}

/** Partie de l'opération fournie par le poste, comparée lors d'un renvoi. */
function clientContent(op: OperationEnvelope | StoredOperation): string {
  const e = toJournalEntry(op, 0, op.localTs);
  return canonicalJson({ ...e, seq: undefined, serverTs: undefined });
}

/**
 * Journal d'opérations append-only (ADR-0002).
 * Seule porte d'écriture des opérations métier ; aucune méthode de modification ni de suppression.
 */
@Injectable()
export class JournalService {
  constructor(private readonly db: DatabaseService) {}

  /**
   * Ajoute une opération à la chaîne de son officine.
   * Idempotent : un renvoi du même identifiant avec le même contenu renvoie l'opération existante.
   */
  async append(tenantId: string, input: unknown): Promise<AppendResult> {
    return this.db.withTenant(tenantId, (client) => this.appendWith(client, tenantId, input));
  }

  /**
   * Variante transactionnelle : ajoute l'opération dans la transaction `client` (ouverte par
   * DatabaseService.withTenant), pour l'écrire atomiquement avec un changement de référentiel.
   */
  async appendWith(client: PoolClient, tenantId: string, input: unknown): Promise<AppendResult> {
    const parsed = operationEnvelopeSchema.safeParse(input);
    if (!parsed.success) throw new InvalidOperationError(parsed.error.message);
    const op = parsed.data;
    if (op.tenantId !== tenantId) {
      throw new TenantMismatchError("L'opération n'appartient pas à l'officine courante");
    }
    if (op.linkedOperationId && !op.reason?.trim()) {
      throw new InvalidOperationError('Une contre-opération exige un motif');
    }

    // Verrou de la tête de chaîne : sérialise les ajouts d'une même officine.
    const head = await client.query<{ last_seq: string; last_hash: string }>(
      'SELECT last_seq, last_hash FROM tenant_chain_heads WHERE tenant_id = $1 FOR UPDATE',
      [tenantId],
    );
    if (head.rowCount === 0) throw new TenantMismatchError('Officine inconnue');

    const existing = await this.findById(client, op.id);
    if (existing) {
      if (clientContent(existing) !== clientContent(op)) {
        throw new IdempotencyConflictError(
          `L'identifiant ${op.id} existe déjà avec un contenu différent`,
        );
      }
      return { operation: existing, duplicate: true };
    }

    const seq = Number(head.rows[0]!.last_seq) + 1;
    const prevHash = head.rows[0]!.last_hash;
    const entry = toJournalEntry(op, seq, new Date());
    const hash = chainHash(prevHash, entry);

    await client
      .query(
        `INSERT INTO operations (${COLUMNS})
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [
          entry.id,
          entry.tenantId,
          entry.seq,
          entry.type,
          entry.authorId,
          entry.deviceId,
          entry.cashSessionId,
          entry.localTs,
          entry.serverTs,
          entry.amountXof,
          entry.linkedOperationId,
          entry.reason,
          JSON.stringify(entry.payload),
          prevHash,
          hash,
        ],
      )
      .catch((err: { code?: string }) => {
        // Identifiant déjà utilisé par une autre officine (invisible ici à cause de la RLS).
        if (err.code === '23505') {
          throw new IdempotencyConflictError(`L'identifiant ${op.id} est déjà utilisé`);
        }
        throw err;
      });
    await client.query(
      'UPDATE tenant_chain_heads SET last_seq = $2, last_hash = $3 WHERE tenant_id = $1',
      [tenantId, seq, hash],
    );
    return { operation: { ...entry, prevHash, hash }, duplicate: false };
  }

  async list(tenantId: string): Promise<StoredOperation[]> {
    return this.db.withTenant(tenantId, async (client) => {
      const { rows } = await client.query<OperationRow>(
        `SELECT ${COLUMNS} FROM operations ORDER BY seq`,
      );
      return rows.map(fromRow);
    });
  }

  /** Dernières opérations dont le type commence par l'un des préfixes (ex. « role. »). */
  async listByTypePrefixes(
    tenantId: string,
    prefixes: readonly string[],
    limit: number,
  ): Promise<StoredOperation[]> {
    const patterns = prefixes.map((p) => `${p.replace(/[\\%_]/g, '\\$&')}%`);
    return this.db.withTenant(tenantId, async (client) => {
      const { rows } = await client.query<OperationRow>(
        `SELECT ${COLUMNS} FROM operations WHERE type LIKE ANY($1::text[])
         ORDER BY seq DESC LIMIT $2`,
        [patterns, limit],
      );
      return rows.map(fromRow);
    });
  }

  /** Recalcule toute la chaîne de l'officine et signale la première rupture. */
  async verify(tenantId: string): Promise<ChainVerification> {
    const ops = await this.list(tenantId);
    const gap = ops.findIndex((op, i) => op.seq !== i + 1);
    const broken = verifyChain(
      ops.map(({ prevHash, hash, ...entry }) => ({ entry, prevHash, hash })),
    );
    const first = [gap, broken].filter((i) => i >= 0).sort((a, b) => a - b)[0];
    return {
      ok: first === undefined,
      count: ops.length,
      brokenAtSeq: first === undefined ? null : first + 1,
    };
  }

  private async findById(client: PoolClient, id: string): Promise<StoredOperation | null> {
    const { rows } = await client.query<OperationRow>(
      `SELECT ${COLUMNS} FROM operations WHERE id = $1`,
      [id],
    );
    return rows[0] ? fromRow(rows[0]) : null;
  }
}
