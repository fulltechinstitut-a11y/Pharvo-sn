import { z } from 'zod';
import type { MovementType } from './stock';

/**
 * Régularisation de stock et casse avec seconde validation (PRD Epic E et F ; ADR-0022).
 * Décisions de la titulaire (2026-12-12) : au-delà d'une valeur de 10 000 F (quantité × prix de
 * vente, réglable par l'officine et par rôle), la demande attend dans « Validations en attente »
 * et le stock ne bouge qu'après la validation d'une autre personne habilitée. La casse suit la
 * même règle ; le retrait d'un lot périmé reste direct. « Stock — Créer » peut demander une
 * régularisation (toujours soumise à validation) ; « Stock — Valider » régularise seul sous le seuil.
 */

/** Mouvements soumis à la seconde validation au-delà du seuil. */
export const APPROVAL_MOVEMENT_TYPES = [
  'adjustment',
  'breakage',
] as const satisfies readonly MovementType[];
export type ApprovalMovementType = (typeof APPROVAL_MOVEMENT_TYPES)[number];

export function movementNeedsReview(type: MovementType): type is ApprovalMovementType {
  return (APPROVAL_MOVEMENT_TYPES as readonly MovementType[]).includes(type);
}

export const STOCK_ADJUSTMENT_SECOND_APPROVAL_DEFAULT_XOF = 10_000;

export const stockAdjustmentSettingsSchema = z
  .object({
    /** Seconde validation au-delà de cette valeur, en F CFA (sauf seuil propre au rôle). */
    aboveXof: z.number().int().min(0).max(100_000_000),
  })
  .strict();
export type StockAdjustmentSettings = z.infer<typeof stockAdjustmentSettingsSchema>;

export const DEFAULT_STOCK_ADJUSTMENT_SETTINGS: StockAdjustmentSettings = {
  aboveXof: STOCK_ADJUSTMENT_SECOND_APPROVAL_DEFAULT_XOF,
};

/** Réglages enregistrés, complétés par les valeurs par défaut. */
export function stockAdjustmentSettingsOf(raw: unknown): StockAdjustmentSettings {
  const merged = {
    ...DEFAULT_STOCK_ADJUSTMENT_SETTINGS,
    ...(raw && typeof raw === 'object' ? raw : {}),
  };
  const parsed = stockAdjustmentSettingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : DEFAULT_STOCK_ADJUSTMENT_SETTINGS;
}

/** Valeur d'un mouvement : quantités (dans un sens ou dans l'autre) × prix de vente. */
export function movementValueXof(lines: { quantity: number; unitPriceXof: number }[]): number {
  return lines.reduce((sum, l) => sum + Math.abs(l.quantity) * l.unitPriceXof, 0);
}
