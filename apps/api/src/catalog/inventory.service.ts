import { Injectable } from '@nestjs/common';
import {
  dakarToday,
  inventoryAdjustment,
  locationInZone,
  zoneLabel,
  zonesOverlap,
  type InventoryCampaignView,
  type InventoryCountInput,
  type InventoryOpenInput,
  type InventoryReview,
  type InventoryReviewLine,
  type InventorySheetLine,
  type InventoryStatus,
  type InventoryValidateInput,
} from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { now, PermissionsService } from '../access/permissions.service';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';
import { StockService } from './stock.service';

interface CampaignRow {
  id: string;
  label: string;
  locations: string[] | null;
  opened_by_name: string;
  created_at: Date;
  decision: 'validated' | 'cancelled' | null;
  closed_at: Date | null;
  closed_by_name: string | null;
  comment: string | null;
  counted: string;
  lots: string;
}

interface ZoneLotRow {
  lot_id: string;
  lot_number: string;
  expires_on: Date | string;
  quantity: string;
  product_id: string;
  product_name: string;
  presentation: string | null;
  location: string | null;
  sale_price_xof: string;
}

interface CountRow {
  lot_id: string;
  counted_qty: number;
  theoretical_qty: number;
  counted_by: string;
  counted_by_name: string;
  created_at: Date;
}

const isoDay = (d: Date | string): string =>
  typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10);

/**
 * Lots d'une zone : ceux qui ont du stock, ceux d'un produit actif encore valables (on peut en
 * retrouver en rayon) et ceux déjà comptés. $1 zone (NULL : tout), $2 jour, $3 campagne.
 */
const ZONE_LOTS_SQL = `
  SELECT b.lot_id, b.lot_number, b.expires_on, b.quantity, p.id AS product_id,
         p.name AS product_name, p.presentation, p.location, p.sale_price_xof
  FROM lot_balances b JOIN products p ON p.id = b.product_id
  WHERE ($1::text[] IS NULL OR coalesce(p.location, '') = ANY ($1::text[]))
    AND (b.quantity <> 0
         OR (b.expires_on >= $2::date AND p.status = 'active')
         OR EXISTS (SELECT 1 FROM inventory_counts c WHERE c.campaign_id = $3 AND c.lot_id = b.lot_id))
  ORDER BY p.location NULLS LAST, lower(p.name), b.expires_on, b.lot_number`;

const LAST_COUNTS_SQL = `
  SELECT DISTINCT ON (c.lot_id) c.lot_id, c.counted_qty, c.theoretical_qty, c.counted_by,
         u.full_name AS counted_by_name, c.created_at
  FROM inventory_counts c JOIN users u ON u.id = c.counted_by
  WHERE c.campaign_id = $1
  ORDER BY c.lot_id, c.created_at DESC, c.id DESC`;

const CAMPAIGN_SQL = `
  SELECT c.id, c.label, c.locations, ou.full_name AS opened_by_name, c.created_at,
         x.decision, x.created_at AS closed_at, xu.full_name AS closed_by_name, x.comment,
         (SELECT count(DISTINCT ic.lot_id) FROM inventory_counts ic WHERE ic.campaign_id = c.id)
           AS counted,
         (SELECT count(*) FROM lot_balances b JOIN products p ON p.id = b.product_id
          WHERE (c.locations IS NULL OR coalesce(p.location, '') = ANY (c.locations))
            AND (b.quantity <> 0 OR (b.expires_on >= $1::date AND p.status = 'active')
                 OR EXISTS (SELECT 1 FROM inventory_counts ic
                            WHERE ic.campaign_id = c.id AND ic.lot_id = b.lot_id))) AS lots
  FROM inventory_campaigns c
  JOIN users ou ON ou.id = c.opened_by
  LEFT JOIN inventory_closures x ON x.campaign_id = c.id
  LEFT JOIN users xu ON xu.id = x.decided_by`;

function toCampaign(r: CampaignRow): InventoryCampaignView {
  const status: InventoryStatus = r.decision ?? 'open';
  return {
    id: r.id,
    label: r.label,
    locations: r.locations,
    zoneLabel: zoneLabel(r.locations),
    status,
    openedAt: r.created_at.toISOString(),
    openedByName: r.opened_by_name,
    closedAt: r.closed_at?.toISOString() ?? null,
    closedByName: r.closed_by_name,
    comment: r.comment,
    lots: Number(r.lots),
    counted: Number(r.counted),
  };
}

/**
 * Inventaire avec gel de zone (S12, ADR-0028). Ouverture, abandon et validation : « Stock —
 * Valider » ; comptage : « Stock — Créer ». Le gel est posé en base (migration 0024) : tant que
 * la campagne est ouverte, seuls ventes, retours clients et écarts d'inventaire font bouger le
 * stock de la zone.
 */
@Injectable()
export class InventoryService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
    private readonly perms: PermissionsService,
    private readonly stock: StockService,
  ) {}

  /** Emplacements utilisés par les produits actifs (et nombre de produits), pour choisir la zone. */
  async locations(auth: AuthContext): Promise<{ location: string; products: number }[]> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<{ location: string; products: string }>(
        `SELECT coalesce(location, '') AS location, count(*) AS products
         FROM products WHERE status = 'active'
         GROUP BY 1 ORDER BY (coalesce(location, '') = ''), lower(coalesce(location, ''))`,
      );
      return rows.map((r) => ({ location: r.location, products: Number(r.products) }));
    });
  }

  async list(auth: AuthContext): Promise<InventoryCampaignView[]> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<CampaignRow>(
        `${CAMPAIGN_SQL} ORDER BY (x.decision IS NULL) DESC, c.created_at DESC LIMIT 50`,
        [dakarToday()],
      );
      return rows.map(toCampaign);
    });
  }

  private async campaignWith(client: PoolClient, id: string): Promise<InventoryCampaignView> {
    const { rows } = await client.query<CampaignRow>(`${CAMPAIGN_SQL} WHERE c.id = $2`, [
      dakarToday(),
      id,
    ]);
    if (!rows[0]) throw new NotFoundError('Inventaire introuvable');
    return toCampaign(rows[0]);
  }

  /** Verrouille la campagne (comptages, validation, abandon) et vérifie qu'elle est ouverte. */
  private async openCampaignWith(client: PoolClient, id: string): Promise<InventoryCampaignView> {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `inventory:${id}`,
    ]);
    const campaign = await this.campaignWith(client, id);
    if (campaign.status !== 'open') throw new ConflictError('Cet inventaire est déjà clôturé');
    return campaign;
  }

  async open(auth: AuthContext, input: InventoryOpenInput): Promise<InventoryCampaignView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      // Une ouverture à la fois par officine : deux zones gelées ne se chevauchent jamais.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `inventory-open:${auth.tenantId}`,
      ]);
      const open = (await this.listOpenWith(client)).find((c) =>
        zonesOverlap(c.locations, input.locations),
      );
      if (open) {
        throw new ConflictError(
          `L’inventaire « ${open.label} » (${zoneLabel(open.locations)}) est déjà en cours sur cette zone`,
        );
      }
      const op = governanceOp(auth, 'inventory.open', {
        label: input.label,
        locations: input.locations,
        zone: zoneLabel(input.locations),
      });
      await this.journal.appendWith(client, auth.tenantId, op);
      await client.query(
        `INSERT INTO inventory_campaigns (id, tenant_id, label, locations, opened_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [op.id, auth.tenantId, input.label, input.locations, auth.userId, now()],
      );
      return this.campaignWith(client, op.id);
    });
  }

  private async listOpenWith(
    client: PoolClient,
  ): Promise<{ label: string; locations: string[] | null }[]> {
    const { rows } = await client.query<{ label: string; locations: string[] | null }>(
      `SELECT c.label, c.locations FROM inventory_campaigns c
       WHERE NOT EXISTS (SELECT 1 FROM inventory_closures x WHERE x.campaign_id = c.id)`,
    );
    return rows;
  }

  // --- Comptage (aveugle) -----------------------------------------------------------------------

  private async zoneWith(client: PoolClient, campaign: InventoryCampaignView) {
    const [lots, counts] = await Promise.all([
      client.query<ZoneLotRow>(ZONE_LOTS_SQL, [campaign.locations, dakarToday(), campaign.id]),
      client.query<CountRow>(LAST_COUNTS_SQL, [campaign.id]),
    ]);
    return {
      lots: lots.rows,
      counts: new Map(counts.rows.map((c) => [c.lot_id, c])),
    };
  }

  private static sheetLine(lot: ZoneLotRow, count: CountRow | undefined): InventorySheetLine {
    return {
      lotId: lot.lot_id,
      lotNumber: lot.lot_number,
      expiresOn: isoDay(lot.expires_on),
      productId: lot.product_id,
      productName: lot.product_name,
      presentation: lot.presentation,
      location: lot.location,
      countedQty: count?.counted_qty ?? null,
      countedByName: count?.counted_by_name ?? null,
      countedAt: count?.created_at.toISOString() ?? null,
    };
  }

  /** Feuille de comptage : lots de la zone et quantités déjà comptées, sans le stock théorique. */
  async sheet(
    auth: AuthContext,
    id: string,
  ): Promise<{ campaign: InventoryCampaignView; lines: InventorySheetLine[] }> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const campaign = await this.campaignWith(client, id);
      const { lots, counts } = await this.zoneWith(client, campaign);
      return {
        campaign,
        lines: lots.map((l) => InventoryService.sheetLine(l, counts.get(l.lot_id))),
      };
    });
  }

  /** Enregistre (ou remplace) le comptage d'un lot, avec le stock théorique de cet instant. */
  async count(
    auth: AuthContext,
    id: string,
    input: InventoryCountInput,
  ): Promise<InventorySheetLine> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const campaign = await this.openCampaignWith(client, id);
      // Même verrou que les mouvements : aucune vente du lot ne s'intercale pendant la lecture.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [input.lotId]);
      const { rows } = await client.query<ZoneLotRow>(
        `SELECT b.lot_id, b.lot_number, b.expires_on, b.quantity, p.id AS product_id,
                p.name AS product_name, p.presentation, p.location, p.sale_price_xof
         FROM lot_balances b JOIN products p ON p.id = b.product_id WHERE b.lot_id = $1`,
        [input.lotId],
      );
      const lot = rows[0];
      if (!lot) throw new NotFoundError('Lot introuvable');
      if (!locationInZone(lot.location, campaign.locations)) {
        throw new ValidationError(`Ce lot n’est pas dans la zone « ${campaign.zoneLabel} »`);
      }
      const op = governanceOp(auth, 'inventory.count', {
        campaignId: id,
        lotId: input.lotId,
        productId: lot.product_id,
        quantity: input.quantity,
      });
      await this.journal.appendWith(client, auth.tenantId, op);
      const at = now();
      await client.query(
        `INSERT INTO inventory_counts (id, tenant_id, campaign_id, lot_id, product_id, counted_qty,
           theoretical_qty, counted_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          op.id,
          auth.tenantId,
          id,
          input.lotId,
          lot.product_id,
          input.quantity,
          Number(lot.quantity),
          auth.userId,
          at,
        ],
      );
      const { rows: me } = await client.query<{ full_name: string }>(
        'SELECT full_name FROM users WHERE id = $1',
        [auth.userId],
      );
      return InventoryService.sheetLine(lot, {
        lot_id: lot.lot_id,
        counted_qty: input.quantity,
        theoretical_qty: Number(lot.quantity),
        counted_by: auth.userId,
        counted_by_name: me[0]?.full_name ?? '',
        created_at: at,
      });
    });
  }

  // --- Revue et clôture -----------------------------------------------------------------------

  async review(auth: AuthContext, id: string): Promise<InventoryReview> {
    return this.db.withTenant(auth.tenantId, (client) => this.reviewWith(client, id));
  }

  private async reviewWith(client: PoolClient, id: string): Promise<InventoryReview> {
    const campaign = await this.campaignWith(client, id);
    const { lots, counts } = await this.zoneWith(client, campaign);
    const { rows: closure } = await client.query<{ lines: { lotId: string; reason: string }[] }>(
      'SELECT lines FROM inventory_closures WHERE campaign_id = $1',
      [id],
    );
    const reasons = new Map((closure[0]?.lines ?? []).map((l) => [l.lotId, l.reason]));
    let missing = 0;
    let gapValueXof = 0;
    const lines: InventoryReviewLine[] = lots.map((lot) => {
      const count = counts.get(lot.lot_id);
      const currentQty = Number(lot.quantity);
      const unitPriceXof = Number(lot.sale_price_xof);
      if (!count) {
        if (currentQty !== 0) missing += 1;
        return {
          ...InventoryService.sheetLine(lot, undefined),
          theoreticalQty: null,
          currentQty,
          gap: null,
          applied: null,
          unitPriceXof,
          reason: null,
        };
      }
      const { gap, applied } = inventoryAdjustment(
        count.counted_qty,
        count.theoretical_qty,
        currentQty,
      );
      gapValueXof += Math.abs(gap) * unitPriceXof;
      return {
        ...InventoryService.sheetLine(lot, count),
        theoreticalQty: count.theoretical_qty,
        currentQty,
        gap,
        applied,
        unitPriceXof,
        reason: reasons.get(lot.lot_id) ?? null,
      };
    });
    const counterIds = [...new Set([...counts.values()].map((c) => c.counted_by))];
    return { campaign, lines, missing, gapValueXof, counterIds };
  }

  /**
   * Validation par une personne habilitée qui n'a rien compté : chaque écart motivé devient un
   * mouvement « Écart d'inventaire » sur son lot ; la zone est dégelée.
   */
  async validate(
    auth: AuthContext,
    id: string,
    input: InventoryValidateInput,
  ): Promise<InventoryReview> {
    const denied = await this.db.withTenant(auth.tenantId, async (client) => {
      const campaign = await this.openCampaignWith(client, id);
      const { lots } = await this.zoneWith(client, campaign);
      // Verrou de chaque lot, dans un ordre stable, avant de lire les soldes du moment.
      for (const lotId of lots.map((l) => l.lot_id).sort()) {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lotId]);
      }
      const review = await this.reviewWith(client, id);
      if (review.counterIds.includes(auth.userId)) return true;
      if (review.missing > 0) {
        throw new ValidationError(
          `${review.missing} lot(s) en stock ne sont pas encore comptés : terminez le comptage`,
        );
      }
      const reasons = new Map(input.reasons.map((r) => [r.lotId, r.reason]));
      const gaps = review.lines.filter((l) => l.gap !== null && l.gap !== 0);
      const unexplained = gaps.filter((l) => !reasons.get(l.lotId));
      if (unexplained.length) {
        throw new ValidationError(
          `Motif manquant pour ${unexplained.length} écart(s) : ${unexplained
            .slice(0, 3)
            .map((l) => `${l.productName} (lot ${l.lotNumber})`)
            .join(', ')}`,
        );
      }
      const lines = gaps.map((l) => ({
        lotId: l.lotId,
        productId: l.productId,
        counted: l.countedQty,
        theoretical: l.theoreticalQty,
        applied: l.applied,
        reason: reasons.get(l.lotId)!,
      }));
      const op = {
        ...governanceOp(
          auth,
          'inventory.validate',
          {
            campaignId: id,
            label: campaign.label,
            zone: campaign.zoneLabel,
            counted: review.lines.filter((l) => l.countedQty !== null).length,
            lines,
          },
          input.comment,
        ),
        amountXof: review.gapValueXof,
        linkedOperationId: id,
      };
      await this.journal.appendWith(client, auth.tenantId, op);
      const moves = lines.filter((l) => l.applied !== 0);
      const stockOp = moves.length
        ? await this.stock.recordWith(client, auth, {
            type: 'inventory',
            reason: `Inventaire « ${campaign.label} »`,
            lines: moves.map((l) => ({ lotId: l.lotId, quantity: l.applied! })),
          })
        : null;
      await client.query(
        `INSERT INTO inventory_closures (campaign_id, tenant_id, decision, comment, lines,
           stock_operation_id, decided_by, operation_id, created_at)
         VALUES ($1, $2, 'validated', $3, $4, $5, $6, $7, $8)`,
        [
          id,
          auth.tenantId,
          input.comment,
          JSON.stringify(lines),
          stockOp?.operationId ?? null,
          auth.userId,
          op.id,
          now(),
        ],
      );
      return false;
    });
    if (denied) {
      return this.perms.deny(
        auth,
        { reason: 'self_validation', campaignId: id },
        'Vous avez compté dans cet inventaire : une autre personne habilitée doit le valider',
      );
    }
    return this.review(auth, id);
  }

  /** Abandon motivé : aucun mouvement de stock, la zone est dégelée. */
  async cancel(auth: AuthContext, id: string, reason: string): Promise<InventoryCampaignView> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const campaign = await this.openCampaignWith(client, id);
      const op = {
        ...governanceOp(
          auth,
          'inventory.cancel',
          { campaignId: id, label: campaign.label },
          reason,
        ),
        linkedOperationId: id,
      };
      await this.journal.appendWith(client, auth.tenantId, op);
      await client.query(
        `INSERT INTO inventory_closures (campaign_id, tenant_id, decision, comment, decided_by,
           operation_id, created_at)
         VALUES ($1, $2, 'cancelled', $3, $4, $5, $6)`,
        [id, auth.tenantId, reason, auth.userId, op.id, now()],
      );
      return this.campaignWith(client, id);
    });
  }
}
