import { z } from 'zod';
import { OTHER_REASON } from './reversal';

/**
 * Remises exceptionnelles et changements de prix (PRD Epic E, B-04 ; ADR-0019).
 * Décisions de la titulaire (2026-12-11) : remise sur le total du ticket, en % ou en F CFA, avec
 * un motif ; seconde validation sur place (identifiant + PIN) au-delà de 1 000 F ou de 10 % du
 * ticket. Changement de prix : motif obligatoire ; au-delà de 10 % de variation, il attend la
 * validation d'une autre personne et l'ancien prix reste en vigueur.
 */

export const DISCOUNT_KINDS = ['percent', 'amount'] as const;
export type DiscountKind = (typeof DISCOUNT_KINDS)[number];
export const DISCOUNT_KIND_LABELS: Record<DiscountKind, string> = {
  percent: 'Pourcentage',
  amount: 'Montant',
};

export const DEFAULT_DISCOUNT_REASONS = [
  'Client fidèle',
  'Geste commercial',
  'Personnel de l’officine',
  'Produit à date courte',
  'Arrondi',
  OTHER_REASON,
] as const;

export const DISCOUNT_SECOND_APPROVAL_DEFAULT_XOF = 1_000;
export const DISCOUNT_SECOND_APPROVAL_DEFAULT_PCT = 10;
export const PRICE_CHANGE_SECOND_APPROVAL_DEFAULT_PCT = 10;

const reasonText = z.string().trim().min(2).max(60);

export const pricingSettingsSchema = z
  .object({
    /** Remise : seconde validation au-delà de ce montant (sauf seuil propre au rôle). */
    discountAboveXof: z.number().int().min(0).max(100_000_000),
    /** Remise : seconde validation au-delà de ce pourcentage du ticket. */
    discountAbovePct: z.number().int().min(0).max(100),
    discountReasons: z
      .array(reasonText)
      .min(1)
      .max(20)
      .refine((r) => new Set(r).size === r.length, 'Un motif figure deux fois'),
    /** Changement de prix : seconde validation au-delà de cette variation, en %. */
    priceChangeAbovePct: z.number().int().min(0).max(1_000),
  })
  .strict();
export type PricingSettings = z.infer<typeof pricingSettingsSchema>;

export const DEFAULT_PRICING_SETTINGS: PricingSettings = {
  discountAboveXof: DISCOUNT_SECOND_APPROVAL_DEFAULT_XOF,
  discountAbovePct: DISCOUNT_SECOND_APPROVAL_DEFAULT_PCT,
  discountReasons: [...DEFAULT_DISCOUNT_REASONS],
  priceChangeAbovePct: PRICE_CHANGE_SECOND_APPROVAL_DEFAULT_PCT,
};

/** Réglages enregistrés, complétés par les valeurs par défaut. */
export function pricingSettingsOf(raw: unknown): PricingSettings {
  const merged = { ...DEFAULT_PRICING_SETTINGS, ...(raw && typeof raw === 'object' ? raw : {}) };
  const parsed = pricingSettingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : DEFAULT_PRICING_SETTINGS;
}

/** Identifiant et code de la personne qui valide sur place (même forme que pour l'ordonnance). */
const cosignerSchema = z
  .object({ login: z.string().trim().min(1).max(40), secret: z.string().min(1).max(200) })
  .strict();

/** Remise demandée au comptoir, sur le total du ticket. */
export const saleDiscountInputSchema = z
  .object({
    kind: z.enum(DISCOUNT_KINDS),
    /** Pourcentage (1 à 99) ou montant en F CFA. */
    value: z.number().int().min(1).max(100_000_000),
    reason: reasonText,
    comment: z
      .string()
      .trim()
      .max(280)
      .optional()
      .transform((v) => (v ? v : undefined)),
    /** Seconde validation sur place : identifiant et PIN d'une autre personne habilitée. */
    approver: cosignerSchema.nullable().default(null),
  })
  .strict()
  .refine((d) => d.kind !== 'percent' || d.value <= 99, {
    message: 'Une remise ne peut pas dépasser 99 %',
    path: ['value'],
  })
  .refine((d) => d.reason !== OTHER_REASON || !!d.comment, {
    message: 'Précisez le motif « Autre » dans le commentaire',
    path: ['comment'],
  });
export type SaleDiscountInput = z.infer<typeof saleDiscountInputSchema>;

/** Montant de la remise, arrondi au franc ; le ticket doit rester payant. */
export function discountAmount(grossXof: number, kind: DiscountKind, value: number): number {
  const amount = kind === 'percent' ? Math.round((grossXof * value) / 100) : value;
  if (amount < 1) throw new Error('Remise trop faible : moins d’un franc');
  if (amount >= grossXof) throw new Error('La remise doit laisser un montant à payer');
  return amount;
}

/** Seuils de l'officine : la remise dépasse-t-elle le montant ou le pourcentage fixé ? */
export function discountExceedsThresholds(
  grossXof: number,
  discountXof: number,
  settings: Pick<PricingSettings, 'discountAboveXof' | 'discountAbovePct'>,
): boolean {
  return (
    discountXof > settings.discountAboveXof ||
    discountXof * 100 > settings.discountAbovePct * grossXof
  );
}

/** Variation d'un prix, en % de l'ancien (un ancien prix nul compte comme une variation infinie). */
export function priceVariationPct(oldXof: number, newXof: number): number {
  if (oldXof === newXof) return 0;
  if (oldXof === 0) return Number.POSITIVE_INFINITY;
  return (Math.abs(newXof - oldXof) * 100) / oldXof;
}

export function priceChangeNeedsApproval(
  oldXof: number,
  newXof: number,
  settings: Pick<PricingSettings, 'priceChangeAbovePct'>,
): boolean {
  return priceVariationPct(oldXof, newXof) > settings.priceChangeAbovePct;
}

/**
 * Remboursement d'un retour sur un ticket remisé : au prorata du net payé, arrondi au franc
 * inférieur ; le dernier retour, qui solde le ticket, rend tout ce qui reste.
 */
export function discountedRefund(
  grossReturnedXof: number,
  sale: { grossXof: number; netXof: number },
  remainingRefundableXof: number,
  completesSale: boolean,
): number {
  if (completesSale) return remainingRefundableXof;
  if (sale.grossXof === sale.netXof) return Math.min(grossReturnedXof, remainingRefundableXof);
  return Math.min(
    Math.floor((grossReturnedXof * sale.netXof) / sale.grossXof),
    remainingRefundableXof,
  );
}
