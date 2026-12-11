import { Injectable } from '@nestjs/common';
import {
  priceChangeNeedsApproval,
  priceVariationPct,
  pricingSettingsOf,
  type PricingSettings,
  type SensitiveDecisionInput,
  type SensitiveRequestStatus,
} from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { now, PermissionsService } from '../access/permissions.service';
import { ConflictError, NotFoundError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';

interface PricePayload {
  productId: string;
  productName: string;
  oldPriceXof: number;
  newPriceXof: number;
  /** Motif complet (la colonne reason de la demande est limitée à 60 caractères). */
  reason?: string;
}

export interface PriceChangeRequestView {
  id: string;
  status: SensitiveRequestStatus;
  productId: string;
  productName: string;
  oldPriceXof: number;
  newPriceXof: number;
  /** Variation en %, arrondie à l'unité. */
  variationPct: number;
  reason: string;
  requestedById: string;
  requestedByName: string;
  deviceName: string;
  requestedAt: string;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionComment: string | null;
}

export interface PriceHistoryEntry {
  id: string;
  oldPriceXof: number;
  newPriceXof: number;
  reason: string;
  requestedByName: string;
  validatedByName: string | null;
  at: string;
}

const STATUS_SQL = `CASE WHEN d.decision = 'rejected' THEN 'rejected'
                         WHEN d.decision = 'approved' THEN 'approved'
                         ELSE 'pending' END`;

type Outcome<T> = { ok: true; value: T } | { ok: false; deny: Record<string, unknown> };

/**
 * Remises et prix (PRD Epic E, B-04 ; ADR-0019) : réglages de l'officine, demandes de changement
 * de prix au-delà du seuil de variation, validation par une autre personne, historique des prix.
 * La remise elle-même est contrôlée à la vente (SalesService).
 */
@Injectable()
export class PricingService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
    private readonly perms: PermissionsService,
  ) {}

  // --- Réglages ------------------------------------------------------------------------------

  async settings(auth: AuthContext): Promise<PricingSettings> {
    return this.db.withTenant(auth.tenantId, (client) => this.settingsWith(client));
  }

  async settingsWith(client: PoolClient): Promise<PricingSettings> {
    const { rows } = await client.query<{ pricing_settings: unknown }>(
      'SELECT pricing_settings FROM tenant_settings',
    );
    return pricingSettingsOf(rows[0]?.pricing_settings);
  }

  async updateSettings(auth: AuthContext, input: PricingSettings): Promise<PricingSettings> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const before = await this.settingsWith(client);
      await this.journal.appendWith(
        client,
        auth.tenantId,
        governanceOp(auth, 'settings.pricing.update', { before, after: input }),
      );
      await client.query(
        `INSERT INTO tenant_settings (tenant_id, pricing_settings, updated_at, updated_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id) DO UPDATE
           SET pricing_settings = $2, updated_at = $3, updated_by = $4`,
        [auth.tenantId, JSON.stringify(input), now(), auth.userId],
      );
      return input;
    });
  }

  // --- Changement de prix ----------------------------------------------------------------------

  /**
   * Appelé par le catalogue, dans sa transaction, quand le prix d'un produit change.
   * Sous le seuil (ou pour le titulaire) : le prix change et l'historique est écrit (`apply`).
   * Au-delà : une demande est créée et l'ancien prix reste en vigueur (`pending`).
   */
  async decidePriceChange(
    client: PoolClient,
    auth: AuthContext,
    product: { id: string; name: string; oldPriceXof: number; newPriceXof: number },
    reason: string,
  ): Promise<{ apply: true } | { apply: false; requestId: string }> {
    const settings = await this.settingsWith(client);
    if (
      auth.isOwner ||
      !priceChangeNeedsApproval(product.oldPriceXof, product.newPriceXof, settings)
    ) {
      return { apply: true };
    }
    const pending = await client.query(
      `SELECT 1 FROM sensitive_requests r
       WHERE r.type = 'price_change' AND r.product_id = $1
         AND NOT EXISTS (SELECT 1 FROM sensitive_decisions d WHERE d.request_id = r.id)`,
      [product.id],
    );
    if (pending.rowCount) {
      throw new ConflictError(
        `Un changement de prix de « ${product.name} » attend déjà une validation`,
      );
    }
    const payload: PricePayload = {
      productId: product.id,
      productName: product.name,
      oldPriceXof: product.oldPriceXof,
      newPriceXof: product.newPriceXof,
      reason,
    };
    const op = {
      ...governanceOp(auth, 'catalog.price_change.request', { ...payload }, reason),
      amountXof: product.newPriceXof,
    };
    await this.journal.appendWith(client, auth.tenantId, op);
    await client.query(
      `INSERT INTO sensitive_requests (id, tenant_id, type, amount_xof, reason, payload,
         product_id, requested_by, device_id, created_at)
       VALUES ($1, $2, 'price_change', $3, $4, $5, $6, $7, $8, $9)`,
      [
        op.id,
        auth.tenantId,
        product.newPriceXof,
        reason.slice(0, 60),
        JSON.stringify(payload),
        product.id,
        auth.userId,
        auth.deviceId,
        now(),
      ],
    );
    return { apply: false, requestId: op.id };
  }

  /** Historique du prix appliqué (l'opération `opId` est déjà au journal). */
  async recordPriceChange(
    client: PoolClient,
    auth: AuthContext,
    change: {
      opId: string;
      productId: string;
      oldPriceXof: number;
      newPriceXof: number;
      reason: string;
      requestedBy: string;
      validatedBy: string | null;
      requestId: string | null;
    },
  ): Promise<void> {
    await client.query(
      `INSERT INTO product_price_changes (id, tenant_id, product_id, old_price_xof, new_price_xof,
         reason, requested_by, validated_by, request_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        change.opId,
        auth.tenantId,
        change.productId,
        change.oldPriceXof,
        change.newPriceXof,
        change.reason,
        change.requestedBy,
        change.validatedBy,
        change.requestId,
        now(),
      ],
    );
  }

  /** Décision d'une autre personne habilitée ; à la validation, le nouveau prix s'applique. */
  async decide(
    auth: AuthContext,
    requestId: string,
    input: SensitiveDecisionInput,
  ): Promise<PriceChangeRequestView> {
    const outcome = await this.db.withTenant(
      auth.tenantId,
      async (client): Promise<Outcome<string>> => {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`request:${requestId}`]);
        const [req] = await this.list(auth, { id: requestId }, client);
        if (!req) throw new NotFoundError('Demande introuvable');
        if (req.status !== 'pending') throw new ConflictError('Cette demande a déjà été traitée');
        if (req.requestedById === auth.userId) {
          return { ok: false, deny: { reason: 'self_validation', requestId } };
        }
        const decision = await this.perms.check(auth, 'discount_price', 'validate');
        if (!decision.allowed) {
          return {
            ok: false,
            deny: { module: 'discount_price', action: 'validate', reason: decision.reason },
          };
        }
        const approve = input.decision === 'approve';
        if (approve) {
          const { rows } = await client.query<{ sale_price_xof: string; status: string }>(
            'SELECT sale_price_xof, status FROM products WHERE id = $1 FOR UPDATE',
            [req.productId],
          );
          const p = rows[0];
          if (!p || p.status !== 'active') {
            throw new ConflictError('Ce produit est archivé : refusez la demande');
          }
          if (Number(p.sale_price_xof) !== req.oldPriceXof) {
            throw new ConflictError('Le prix a changé depuis la demande : refusez-la');
          }
        }
        const op = {
          ...governanceOp(
            auth,
            approve ? 'sensitive.approve' : 'sensitive.reject',
            { requestId, productId: req.productId },
            input.comment?.trim() || (approve ? 'Demande validée' : 'Demande refusée'),
          ),
          amountXof: req.newPriceXof,
          linkedOperationId: requestId,
        };
        await this.journal.appendWith(client, auth.tenantId, op);
        await client.query(
          `INSERT INTO sensitive_decisions (request_id, tenant_id, operation_id, decision,
             decided_by, comment, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            requestId,
            auth.tenantId,
            op.id,
            approve ? 'approved' : 'rejected',
            auth.userId,
            input.comment ?? null,
            now(),
          ],
        );
        if (approve) {
          await client.query(
            `UPDATE products SET sale_price_xof = $2, version = version + 1, updated_at = now(),
               updated_by = $3
             WHERE id = $1`,
            [req.productId, req.newPriceXof, auth.userId],
          );
          const applied = governanceOp(
            auth,
            'catalog.price_changed',
            {
              productId: req.productId,
              requestId,
              before: { salePriceXof: req.oldPriceXof },
              after: { salePriceXof: req.newPriceXof },
              requestedBy: req.requestedById,
              validatedBy: auth.userId,
            },
            req.reason,
          );
          await this.journal.appendWith(client, auth.tenantId, applied);
          await this.recordPriceChange(client, auth, {
            opId: applied.id,
            productId: req.productId,
            oldPriceXof: req.oldPriceXof,
            newPriceXof: req.newPriceXof,
            reason: req.reason,
            requestedBy: req.requestedById,
            validatedBy: auth.userId,
            requestId,
          });
        }
        return { ok: true, value: requestId };
      },
    );
    if (!outcome.ok) {
      return this.perms.deny(
        auth,
        outcome.deny,
        outcome.deny.reason === 'self_validation'
          ? 'Vous ne pouvez pas valider votre propre demande'
          : 'Vous n’avez pas la permission de valider cette demande',
      );
    }
    const [view] = await this.list(auth, { id: outcome.value });
    return view!;
  }

  async list(
    auth: AuthContext,
    filter: { id?: string; productId?: string; status?: SensitiveRequestStatus; limit?: number },
    client?: PoolClient,
  ): Promise<PriceChangeRequestView[]> {
    const run = async (c: PoolClient) => {
      const where: string[] = [`r.type = 'price_change'`];
      const params: unknown[] = [];
      const add = (sql: string, v: unknown) => {
        params.push(v);
        where.push(sql.replace('?', `$${params.length}`));
      };
      if (filter.id) add('r.id = ?', filter.id);
      if (filter.productId) add('r.product_id = ?', filter.productId);
      if (filter.status) add(`(${STATUS_SQL}) = ?`, filter.status);
      params.push(Math.min(filter.limit ?? 100, 200));
      const { rows } = await c.query<{
        id: string;
        status: SensitiveRequestStatus;
        reason: string;
        payload: PricePayload;
        requested_by: string;
        requested_by_name: string;
        device_name: string;
        created_at: Date;
        decided_by_name: string | null;
        decided_at: Date | null;
        decision_comment: string | null;
      }>(
        `SELECT r.id, ${STATUS_SQL} AS status, r.reason, r.payload, r.requested_by,
                u.full_name AS requested_by_name, dv.name AS device_name, r.created_at,
                du.full_name AS decided_by_name, d.created_at AS decided_at,
                d.comment AS decision_comment
         FROM sensitive_requests r
         JOIN users u ON u.id = r.requested_by
         JOIN devices dv ON dv.id = r.device_id
         LEFT JOIN sensitive_decisions d ON d.request_id = r.id
         LEFT JOIN users du ON du.id = d.decided_by
         WHERE ${where.join(' AND ')}
         ORDER BY r.created_at DESC
         LIMIT $${params.length}`,
        params,
      );
      return rows.map((r) => ({
        id: r.id,
        status: r.status,
        productId: r.payload.productId,
        productName: r.payload.productName,
        oldPriceXof: r.payload.oldPriceXof,
        newPriceXof: r.payload.newPriceXof,
        variationPct: Math.round(priceVariationPct(r.payload.oldPriceXof, r.payload.newPriceXof)),
        reason: r.payload.reason ?? r.reason,
        requestedById: r.requested_by,
        requestedByName: r.requested_by_name,
        deviceName: r.device_name,
        requestedAt: r.created_at.toISOString(),
        decidedByName: r.decided_by_name,
        decidedAt: r.decided_at?.toISOString() ?? null,
        decisionComment: r.decision_comment,
      }));
    };
    return client ? run(client) : this.db.withTenant(auth.tenantId, run);
  }

  /** Historique des prix d'un produit, et la demande en attente s'il y en a une. */
  async history(auth: AuthContext, productId: string) {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<{
        id: string;
        old_price_xof: string;
        new_price_xof: string;
        reason: string;
        requested_by_name: string;
        validated_by_name: string | null;
        created_at: Date;
      }>(
        `SELECT c.id, c.old_price_xof, c.new_price_xof, c.reason,
                u.full_name AS requested_by_name, v.full_name AS validated_by_name, c.created_at
         FROM product_price_changes c
         JOIN users u ON u.id = c.requested_by
         LEFT JOIN users v ON v.id = c.validated_by
         WHERE c.product_id = $1
         ORDER BY c.created_at DESC
         LIMIT 50`,
        [productId],
      );
      const changes: PriceHistoryEntry[] = rows.map((r) => ({
        id: r.id,
        oldPriceXof: Number(r.old_price_xof),
        newPriceXof: Number(r.new_price_xof),
        reason: r.reason,
        requestedByName: r.requested_by_name,
        validatedByName: r.validated_by_name,
        at: r.created_at.toISOString(),
      }));
      const [pending] = await this.list(auth, { productId, status: 'pending', limit: 1 }, client);
      return { changes, pending: pending ?? null };
    });
  }
}
