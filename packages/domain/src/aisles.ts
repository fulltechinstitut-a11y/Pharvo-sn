import { z } from 'zod';

/**
 * Rayons et emplacements physiques (ADR-0031). Organisation facultative :
 * Rayon → Étagère → Niveau → Emplacement (ex. Parapharmacie / E02 / N03 / P05).
 *
 * - Un rayon est un repère de rangement : il ne crée, ne supprime ni ne déplace aucune quantité.
 *   Le stock reste calculé uniquement à partir des mouvements ; changer un produit de rayon
 *   n'écrit aucun mouvement de stock.
 * - Le nom du rayon devient l'emplacement du produit (`location`), qui sert de zone
 *   d'inventaire (ADR-0028) : inventorier un rayon revient à inventorier cette zone.
 * - Un rayon se désactive, il ne se supprime jamais : son historique et ses produits restent.
 */

export const AISLE_STATUSES = ['active', 'archived'] as const;
export type AisleStatus = (typeof AISLE_STATUSES)[number];

/** Saisie libre courte : espaces superflus retirés ; vide = non renseigné. */
function optionalText(max: number) {
  return z
    .string()
    .max(max)
    .nullable()
    .default(null)
    .transform((s) => {
      const v = (s ?? '').replace(/\s+/g, ' ').trim();
      return v ? v : null;
    });
}

export const aisleInputSchema = z
  .object({
    /** Nom du rayon : devient l'emplacement (zone d'inventaire) de ses produits. */
    name: z
      .string()
      .max(60)
      .transform((s) => s.replace(/\s+/g, ' ').trim())
      .pipe(z.string().min(1, 'Le nom du rayon est obligatoire')),
    description: optionalText(300),
    /** Où se trouve le rayon dans l'officine (ex. « Salle de vente, mur gauche »). */
    placement: optionalText(120),
  })
  .strict();
export type AisleInput = z.infer<typeof aisleInputSchema>;

export const aisleStatusSchema = z.object({ status: z.enum(AISLE_STATUSES) }).strict();

/** Repère d'étagère, de niveau ou d'emplacement (ex. E02, N03, P05). */
export const positionCodeSchema = optionalText(20);

/** Position facultative d'un produit dans son rayon. */
export interface ProductPosition {
  shelf: string | null;
  shelfLevel: string | null;
  slot: string | null;
}

/** « Parapharmacie · E02 · N03 · P05 » ; `null` si le produit n'a ni rayon ni emplacement. */
export function positionLabel(
  p: ProductPosition & { aisleName?: string | null; location?: string | null },
): string | null {
  const parts = [
    p.aisleName ?? p.location ?? null,
    p.shelf && `Étagère ${p.shelf}`,
    p.shelfLevel && `Niveau ${p.shelfLevel}`,
    p.slot && `Emplacement ${p.slot}`,
  ].filter((x): x is string => Boolean(x));
  return parts.length ? parts.join(' · ') : null;
}

/** Indicateurs d'un rayon (tableau de bord des rayons). `aisleId` null : produits sans rayon. */
export interface AisleOverview {
  aisleId: string | null;
  name: string;
  status: AisleStatus | null;
  /** Produits actifs rangés dans le rayon. */
  products: number;
  /** Stock vendable nul. */
  outOfStock: number;
  /** Stock vendable positif mais inférieur ou égal au stock minimum. */
  belowThreshold: number;
  /** Au moins un lot proche de la péremption. */
  expiringSoon: number;
  /** Au moins un lot périmé encore en stock. */
  expired: number;
}
