/**
 * Tests d'intégration du journal append-only contre une vraie base PostgreSQL.
 * Ignorés si DATABASE_URL n'est pas défini ; toujours exécutés en CI.
 */
import { randomUUID } from 'node:crypto';
import type { OperationEnvelope } from '@pharvo/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DatabaseService } from '../src/database/database.service';
import {
  IdempotencyConflictError,
  InvalidOperationError,
  TenantMismatchError,
} from '../src/journal/journal.errors';
import { JournalService } from '../src/journal/journal.service';
import { TenantsService } from '../src/tenants/tenants.service';

const hasDb = Boolean(process.env.DATABASE_URL);

function makeOp(tenantId: string, overrides: Partial<OperationEnvelope> = {}): OperationEnvelope {
  return {
    id: randomUUID(),
    tenantId,
    type: 'sale.validated',
    authorId: randomUUID(),
    deviceId: randomUUID(),
    cashSessionId: null,
    localTs: new Date().toISOString(),
    amountXof: 2500,
    linkedOperationId: null,
    reason: null,
    payload: { lines: [{ sku: 'DOLI500', qty: 1, unitPriceXof: 2500 }] },
    ...overrides,
  };
}

describe.skipIf(!hasDb)('journal append-only (PostgreSQL)', () => {
  let db: DatabaseService;
  let journal: JournalService;
  let tenants: TenantsService;
  let tenantA: string;
  let tenantB: string;

  beforeAll(async () => {
    db = new DatabaseService();
    journal = new JournalService(db);
    tenants = new TenantsService(db);
    tenantA = (await tenants.create('Pharmacie test A')).id;
    tenantB = (await tenants.create('Pharmacie test B')).id;
  });

  afterAll(async () => {
    await db.onModuleDestroy();
  });

  describe('chaînage', () => {
    it('numérote et chaîne les opérations', async () => {
      const t = (await tenants.create('Chaîne')).id;
      const first = await journal.append(t, makeOp(t));
      const second = await journal.append(t, makeOp(t, { amountXof: 1200 }));

      expect(first.operation.seq).toBe(1);
      expect(first.operation.prevHash).toBe('0'.repeat(64));
      expect(second.operation.seq).toBe(2);
      expect(second.operation.prevHash).toBe(first.operation.hash);
      expect(await journal.verify(t)).toEqual({ ok: true, count: 2, brokenAtSeq: null });
    });

    it('relit exactement ce qui a été haché (dates, montants, payload)', async () => {
      const t = (await tenants.create('Relecture')).id;
      const op = makeOp(t, {
        localTs: '2026-12-08T23:59:59.123+00:00',
        amountXof: 9_007_199_254,
        payload: { z: 1, a: { nested: [1, 'deux', null] } },
      });
      await journal.append(t, op);
      expect((await journal.verify(t)).ok).toBe(true);
    });
  });

  describe('idempotence (renvois depuis un poste hors-ligne)', () => {
    it('un renvoi identique ne crée aucune nouvelle écriture', async () => {
      const t = (await tenants.create('Idempotence')).id;
      const op = makeOp(t);
      const first = await journal.append(t, op);
      const again = await journal.append(t, { ...op });
      const third = await journal.append(t, op);

      expect(first.duplicate).toBe(false);
      expect(again.duplicate).toBe(true);
      expect(third.duplicate).toBe(true);
      expect(again.operation.hash).toBe(first.operation.hash);
      expect(await journal.list(t)).toHaveLength(1);
    });

    it('refuse un identifiant réutilisé avec un autre contenu', async () => {
      const t = (await tenants.create('Conflit id')).id;
      const op = makeOp(t);
      await journal.append(t, op);
      await expect(journal.append(t, { ...op, amountXof: 1 })).rejects.toBeInstanceOf(
        IdempotencyConflictError,
      );
    });
  });

  describe('contre-opérations', () => {
    it('exige un motif pour une opération liée', async () => {
      const sale = await journal.append(tenantA, makeOp(tenantA));
      await expect(
        journal.append(
          tenantA,
          makeOp(tenantA, { type: 'sale.cancel', linkedOperationId: sale.operation.id }),
        ),
      ).rejects.toBeInstanceOf(InvalidOperationError);

      const cancel = await journal.append(
        tenantA,
        makeOp(tenantA, {
          type: 'sale.cancel',
          amountXof: -2500,
          linkedOperationId: sale.operation.id,
          reason: 'Erreur de produit',
        }),
      );
      expect(cancel.operation.linkedOperationId).toBe(sale.operation.id);
    });

    it('la base refuse aussi une opération liée sans motif', async () => {
      const sale = await journal.append(tenantA, makeOp(tenantA));
      await expect(
        db.withTenant(tenantA, (c) =>
          c.query(
            `INSERT INTO operations (id, tenant_id, seq, type, author_id, device_id, local_ts,
               server_ts, linked_operation_id, prev_hash, hash)
             VALUES ($1, $2, 999999, 'sale.cancel', $3, $3, now(), now(), $4, $5, $5)`,
            [randomUUID(), tenantA, randomUUID(), sale.operation.id, '0'.repeat(64)],
          ),
        ),
      ).rejects.toThrow(/counter_operation_has_reason/);
    });

    it('interdit de lier une opération d’une autre officine', async () => {
      const saleA = await journal.append(tenantA, makeOp(tenantA));
      await expect(
        journal.append(
          tenantB,
          makeOp(tenantB, {
            type: 'sale.cancel',
            linkedOperationId: saleA.operation.id,
            reason: 'Tentative croisée',
          }),
        ),
      ).rejects.toThrow(/foreign key/i);
    });
  });

  describe('append-only : aucune modification ni suppression', () => {
    it('le rôle applicatif ne peut ni modifier ni supprimer', async () => {
      const { operation } = await journal.append(tenantA, makeOp(tenantA));
      await expect(
        db.withTenant(tenantA, (c) =>
          c.query('UPDATE operations SET amount_xof = 0 WHERE id = $1', [operation.id]),
        ),
      ).rejects.toThrow(/permission denied/i);
      await expect(
        db.withTenant(tenantA, (c) =>
          c.query('DELETE FROM operations WHERE id = $1', [operation.id]),
        ),
      ).rejects.toThrow(/permission denied/i);
      await expect(db.withTenant(tenantA, (c) => c.query('TRUNCATE operations'))).rejects.toThrow(
        /permission denied/i,
      );
    });

    it('même le propriétaire de la base est bloqué par le trigger', async () => {
      const { operation } = await journal.append(tenantA, makeOp(tenantA));
      await expect(
        db.withPlatform((c) =>
          c.query('UPDATE operations SET amount_xof = 0 WHERE id = $1', [operation.id]),
        ),
      ).rejects.toThrow(/append-only/);
      await expect(
        db.withPlatform((c) => c.query('DELETE FROM operations WHERE id = $1', [operation.id])),
      ).rejects.toThrow(/append-only/);
      // Refusé par le trigger, ou plus tôt encore par les clés étrangères (lots, mouvements de stock).
      await expect(db.withPlatform((c) => c.query('TRUNCATE operations'))).rejects.toThrow(
        /append-only|referenced in a foreign key/,
      );
    });

    it('détecte une falsification faite en contournant le trigger', async () => {
      const t = (await tenants.create('Falsification')).id;
      await journal.append(t, makeOp(t, { amountXof: 1000 }));
      const target = await journal.append(t, makeOp(t, { amountXof: 5000 }));
      await journal.append(t, makeOp(t, { amountXof: 3000 }));
      expect((await journal.verify(t)).ok).toBe(true);

      // Simulation d'un administrateur malveillant qui désactive le trigger et modifie un montant.
      await db.withPlatform(async (c) => {
        await c.query('ALTER TABLE operations DISABLE TRIGGER operations_no_update_delete');
        await c.query('UPDATE operations SET amount_xof = 50 WHERE id = $1', [target.operation.id]);
        await c.query('ALTER TABLE operations ENABLE TRIGGER operations_no_update_delete');
      });

      expect(await journal.verify(t)).toEqual({ ok: false, count: 3, brokenAtSeq: 2 });
    });
  });

  describe('isolation des officines (RLS)', () => {
    it('une officine ne voit jamais les opérations d’une autre', async () => {
      const { operation } = await journal.append(tenantA, makeOp(tenantA));
      const seenByB = await journal.list(tenantB);
      expect(seenByB.find((o) => o.id === operation.id)).toBeUndefined();
      expect(seenByB.every((o) => o.tenantId === tenantB)).toBe(true);

      const direct = await db.withTenant(tenantB, (c) =>
        c.query('SELECT id FROM operations WHERE id = $1', [operation.id]),
      );
      expect(direct.rowCount).toBe(0);
    });

    it('refuse d’écrire une opération pour une autre officine', async () => {
      await expect(journal.append(tenantB, makeOp(tenantA))).rejects.toBeInstanceOf(
        TenantMismatchError,
      );
      // Même en SQL direct, la politique WITH CHECK bloque l'insertion.
      await expect(
        db.withTenant(tenantB, (c) =>
          c.query(
            `INSERT INTO operations (id, tenant_id, seq, type, author_id, device_id, local_ts,
               server_ts, prev_hash, hash)
             VALUES ($1, $2, 999999, 'x', $3, $3, now(), now(), $4, $4)`,
            [randomUUID(), tenantA, randomUUID(), '0'.repeat(64)],
          ),
        ),
      ).rejects.toThrow(/row-level security/i);
    });

    it('sans officine positionnée, le rôle applicatif ne voit rien', async () => {
      await journal.append(tenantA, makeOp(tenantA));
      const rows = await db.withPlatform(async (c) => {
        await c.query('SET LOCAL ROLE pharvo_app');
        return (await c.query('SELECT count(*)::int AS n FROM operations')).rows[0] as {
          n: number;
        };
      });
      expect(rows.n).toBe(0);
    });

    it('une officine ne voit que sa propre fiche', async () => {
      const visible = await db.withTenant(tenantB, (c) => c.query('SELECT id FROM tenants'));
      expect(visible.rows).toEqual([{ id: tenantB }]);
    });

    it('un identifiant déjà pris par une autre officine est refusé sans fuite', async () => {
      const { operation } = await journal.append(tenantA, makeOp(tenantA));
      await expect(
        journal.append(tenantB, makeOp(tenantB, { id: operation.id })),
      ).rejects.toBeInstanceOf(IdempotencyConflictError);
    });
  });

  describe('concurrence multi-postes', () => {
    it('20 ajouts simultanés produisent une chaîne continue et intègre', async () => {
      const t = (await tenants.create('Concurrence')).id;
      const ops = Array.from({ length: 20 }, () => makeOp(t, { deviceId: randomUUID() }));
      // Chaque opération est envoyée deux fois en parallèle (renvoi réseau).
      const results = await Promise.all([...ops, ...ops].map((op) => journal.append(t, op)));

      expect(results.filter((r) => !r.duplicate)).toHaveLength(20);
      const stored = await journal.list(t);
      expect(stored.map((o) => o.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
      expect(await journal.verify(t)).toEqual({ ok: true, count: 20, brokenAtSeq: null });
    });
  });
});
