import { z } from 'zod';

/**
 * Inventaire avec gel de zone (PRD F-06 ; ADR-0028). Décisions de la titulaire (2026-12-12) :
 * - une zone est un ou plusieurs **emplacements physiques** (rayon, réserve…) portés par la
 *   fiche produit, ou toute l'officine ;
 * - pendant l'inventaire, **tout est gelé sauf les ventes** (et leurs retours) : réceptions,
 *   casse, péremption, régularisations sont refusées sur les produits de la zone ;
 * - le **comptage est aveugle** : le compteur ne voit pas le stock théorique ;
 * - chaque écart porte un **motif** et la campagne est **validée par une autre personne que les
 *   compteurs** ; les écarts deviennent alors des mouvements « Écart d'inventaire » par lot.
 */

/** Valeur qui désigne, dans une zone, les produits sans emplacement. */
export const NO_LOCATION = '';
export const NO_LOCATION_LABEL = 'Sans emplacement';
export const WHOLE_PHARMACY_LABEL = 'Toute l’officine';

/** Emplacement saisi : espaces superflus retirés ; vide = sans emplacement. */
export function normalizeLocation(raw: string | null | undefined): string | null {
  const s = (raw ?? '').replace(/\s+/g, ' ').trim();
  return s ? s : null;
}

export const locationSchema = z
  .string()
  .max(60)
  .nullable()
  .default(null)
  .transform((s) => normalizeLocation(s));

/** Le produit (par son emplacement) est-il dans la zone ? `null` : toute l'officine. */
export function locationInZone(location: string | null, zone: readonly string[] | null): boolean {
  return zone === null || zone.includes(location ?? NO_LOCATION);
}

/** Les deux zones ont-elles au moins un emplacement en commun ? */
export function zonesOverlap(a: readonly string[] | null, b: readonly string[] | null): boolean {
  if (a === null || b === null) return true;
  return a.some((l) => b.includes(l));
}

export function zoneLabel(zone: readonly string[] | null): string {
  if (zone === null) return WHOLE_PHARMACY_LABEL;
  return zone.map((l) => (l === NO_LOCATION ? NO_LOCATION_LABEL : l)).join(', ');
}

export const inventoryOpenSchema = z
  .object({
    label: z.string().trim().min(2).max(80),
    /** `null` : toute l'officine. '' : produits sans emplacement. */
    locations: z
      .array(z.string().max(60))
      .min(1)
      .max(50)
      .nullable()
      .transform((ls) =>
        ls === null ? null : [...new Set(ls.map((l) => normalizeLocation(l) ?? NO_LOCATION))],
      ),
  })
  .strict();
export type InventoryOpenInput = z.infer<typeof inventoryOpenSchema>;

export const inventoryCountSchema = z
  .object({
    lotId: z.string().uuid(),
    quantity: z.number().int().min(0).max(1_000_000),
  })
  .strict();
export type InventoryCountInput = z.infer<typeof inventoryCountSchema>;

export const inventoryValidateSchema = z
  .object({
    /** Motif de chaque écart (lot dont le compté diffère du théorique). */
    reasons: z
      .array(
        z.object({ lotId: z.string().uuid(), reason: z.string().trim().min(3).max(300) }).strict(),
      )
      .max(5000)
      .default([]),
    comment: z.string().trim().max(500).nullable().default(null),
  })
  .strict();
export type InventoryValidateInput = z.infer<typeof inventoryValidateSchema>;

export const inventoryCancelSchema = z
  .object({ reason: z.string().trim().min(3).max(500) })
  .strict();

export const INVENTORY_STATUSES = ['open', 'validated', 'cancelled'] as const;
export type InventoryStatus = (typeof INVENTORY_STATUSES)[number];
export const INVENTORY_STATUS_LABELS: Record<InventoryStatus, string> = {
  open: 'En cours (zone gelée)',
  validated: 'Validé',
  cancelled: 'Abandonné',
};

/**
 * Écart à régulariser : compté − théorique au moment du comptage. Les ventes faites après le
 * comptage ont baissé le réel comme le théorique ; si le stock actuel ne suffit plus à absorber
 * un écart négatif, on régularise jusqu'à zéro.
 */
export function inventoryAdjustment(
  counted: number,
  theoreticalAtCount: number,
  currentBalance: number,
): { gap: number; applied: number } {
  const gap = counted - theoreticalAtCount;
  return { gap, applied: Math.max(gap, -currentBalance) };
}

export interface InventoryCampaignView {
  id: string;
  label: string;
  locations: string[] | null;
  zoneLabel: string;
  status: InventoryStatus;
  openedAt: string;
  openedByName: string;
  closedAt: string | null;
  closedByName: string | null;
  comment: string | null;
  /** Lots de la zone (stock non nul ou lot non périmé), comptés, écarts (si visibles). */
  lots: number;
  counted: number;
}

/** Ligne de la feuille de comptage : jamais le stock théorique. */
export interface InventorySheetLine {
  lotId: string;
  lotNumber: string;
  expiresOn: string;
  productId: string;
  productName: string;
  presentation: string | null;
  location: string | null;
  countedQty: number | null;
  countedByName: string | null;
  countedAt: string | null;
}

/** Ligne de revue (validation) : théorique, compté, écart, valeur. */
export interface InventoryReviewLine extends InventorySheetLine {
  theoreticalQty: number | null;
  currentQty: number;
  gap: number | null;
  applied: number | null;
  unitPriceXof: number;
  reason: string | null;
}

export interface InventoryReview {
  campaign: InventoryCampaignView;
  lines: InventoryReviewLine[];
  /** Lots au stock non nul pas encore comptés (bloquent la validation). */
  missing: number;
  gapValueXof: number;
  counterIds: string[];
}
