import { Injectable } from '@nestjs/common';
import type { SupplierInput } from '@pharvo/domain';
import { ConflictError, NotFoundError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';

export interface SupplierView {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  status: 'active' | 'archived';
  version: number;
  receptionCount: number;
  lastReceptionAt: string | null;
}

interface SupplierRow {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  status: 'active' | 'archived';
  version: number;
  reception_count: string;
  last_reception_at: Date | null;
}

const SELECT = `
  SELECT s.id, s.name, s.phone, s.email, s.address, s.notes, s.status, s.version,
         (SELECT count(*) FROM receptions r
            WHERE r.supplier_id = s.id AND r.status = 'validated') AS reception_count,
         (SELECT max(r.validated_at) FROM receptions r
            WHERE r.supplier_id = s.id AND r.status = 'validated') AS last_reception_at
  FROM suppliers s`;

const toView = (r: SupplierRow): SupplierView => ({
  id: r.id,
  name: r.name,
  phone: r.phone,
  email: r.email,
  address: r.address,
  notes: r.notes,
  status: r.status,
  version: r.version,
  receptionCount: Number(r.reception_count),
  lastReceptionAt: r.last_reception_at?.toISOString() ?? null,
});

const duplicateName = (err: { code?: string }): never => {
  if (err.code === '23505') throw new ConflictError('Un fournisseur actif porte déjà ce nom');
  throw err;
};

/**
 * Fournisseurs (F-07). Rien ne se supprime : un fournisseur s'archive, son historique reste.
 * Chaque création ou modification est écrite au journal avec l'état avant / après.
 */
@Injectable()
export class SuppliersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
  ) {}

  async list(auth: AuthContext, includeArchived = false): Promise<SupplierView[]> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<SupplierRow>(
        `${SELECT} ${includeArchived ? '' : `WHERE s.status = 'active'`}
         ORDER BY s.status, lower(s.name), s.id`,
      );
      return rows.map(toView);
    });
  }

  async get(auth: AuthContext, id: string): Promise<SupplierView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<SupplierRow>(`${SELECT} WHERE s.id = $1`, [id]);
      if (!rows[0]) throw new NotFoundError('Fournisseur introuvable');
      return toView(rows[0]);
    });
  }

  async create(auth: AuthContext, input: SupplierInput): Promise<SupplierView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client
        .query<{ id: string }>(
          `INSERT INTO suppliers (tenant_id, name, phone, email, address, notes, created_by,
             updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $7) RETURNING id`,
          [
            auth.tenantId,
            input.name,
            input.phone,
            input.email,
            input.address,
            input.notes,
            auth.userId,
          ],
        )
        .catch(duplicateName);
      const id = rows[0]!.id;
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'supplier.created', { supplierId: id, after: input }),
      );
      const created = await client.query<SupplierRow>(`${SELECT} WHERE s.id = $1`, [id]);
      return toView(created.rows[0]!);
    });
  }

  async update(
    auth: AuthContext,
    id: string,
    input: SupplierInput,
    reason: string,
  ): Promise<SupplierView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const lock = await client.query(
        `SELECT 1 FROM suppliers WHERE id = $1 AND status = 'active' FOR UPDATE`,
        [id],
      );
      if (!lock.rowCount) throw new NotFoundError('Fournisseur introuvable ou archivé');
      const { rows: before } = await client.query<SupplierRow>(`${SELECT} WHERE s.id = $1`, [id]);
      await client
        .query(
          `UPDATE suppliers SET name = $2, phone = $3, email = $4, address = $5, notes = $6,
             version = version + 1, updated_at = now(), updated_by = $7
           WHERE id = $1`,
          [id, input.name, input.phone, input.email, input.address, input.notes, auth.userId],
        )
        .catch(duplicateName);
      const b = toView(before[0]!);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(
          auth,
          'supplier.updated',
          {
            supplierId: id,
            version: b.version + 1,
            before: {
              name: b.name,
              phone: b.phone,
              email: b.email,
              address: b.address,
              notes: b.notes,
            },
            after: input,
          },
          reason,
        ),
      );
      const after = await client.query<SupplierRow>(`${SELECT} WHERE s.id = $1`, [id]);
      return toView(after.rows[0]!);
    });
  }

  async archive(auth: AuthContext, id: string, reason: string): Promise<SupplierView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const res = await client.query(
        `UPDATE suppliers SET status = 'archived', version = version + 1, updated_at = now(),
           updated_by = $2
         WHERE id = $1 AND status = 'active'`,
        [id, auth.userId],
      );
      if (!res.rowCount) throw new NotFoundError('Fournisseur introuvable ou déjà archivé');
      const drafts = await client.query(
        `SELECT 1 FROM receptions WHERE supplier_id = $1 AND status = 'draft' LIMIT 1`,
        [id],
      );
      if (drafts.rowCount) {
        throw new ConflictError(
          'Ce fournisseur a une réception en brouillon : la valider ou l’annuler d’abord',
        );
      }
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'supplier.archived', { supplierId: id }, reason),
      );
      const after = await client.query<SupplierRow>(`${SELECT} WHERE s.id = $1`, [id]);
      return toView(after.rows[0]!);
    });
  }
}
