import { z } from 'zod';
import { OTHER_REASON } from './reversal';
import { PAYMENT_REFERENCE_REQUIRED, SETTLEMENT_METHODS, type SettlementMethod } from './sales';

/**
 * Correction du moyen de paiement d'un ticket (PRD Epic E ; ADR-0021).
 * Décisions de la titulaire (2026-12-12) : seulement pour un ticket de la session de caisse encore
 * ouverte ; quand les espèces baissent (espèces → Wave, Orange Money, carte), une autre personne
 * habilitée valide sur place (identifiant + PIN), quel que soit le montant ; dans l'autre sens, la
 * personne corrige seule avec un motif. Le crédit client est exclu. Permission dédiée.
 * Le paiement d'origine n'est jamais modifié : la correction s'ajoute et se lit avec lui.
 */

export const DEFAULT_PAYMENT_CORRECTION_REASONS = [
  'Erreur de saisie du moyen',
  'Le client a changé de moyen',
  'Paiement électronique non abouti',
  OTHER_REASON,
] as const;

const reasonText = z.string().trim().min(2).max(60);

export const paymentCorrectionSettingsSchema = z
  .object({
    reasons: z
      .array(reasonText)
      .min(1)
      .max(20)
      .refine((r) => new Set(r).size === r.length, 'Un motif figure deux fois'),
  })
  .strict();
export type PaymentCorrectionSettings = z.infer<typeof paymentCorrectionSettingsSchema>;

export const DEFAULT_PAYMENT_CORRECTION_SETTINGS: PaymentCorrectionSettings = {
  reasons: [...DEFAULT_PAYMENT_CORRECTION_REASONS],
};

export function paymentCorrectionSettingsOf(raw: unknown): PaymentCorrectionSettings {
  const merged = {
    ...DEFAULT_PAYMENT_CORRECTION_SETTINGS,
    ...(raw && typeof raw === 'object' ? raw : {}),
  };
  const parsed = paymentCorrectionSettingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : DEFAULT_PAYMENT_CORRECTION_SETTINGS;
}

const cosignerSchema = z
  .object({ login: z.string().trim().min(1).max(40), secret: z.string().min(1).max(200) })
  .strict();

export const paymentCorrectionInputSchema = z
  .object({
    /** Identifiant choisi par le poste : un renvoi ne crée pas de doublon. */
    clientCorrectionId: z.string().uuid(),
    fromMethod: z.enum(SETTLEMENT_METHODS),
    toMethod: z.enum(SETTLEMENT_METHODS),
    amountXof: z.number().int().min(1).max(100_000_000),
    /** Référence de la transaction Wave / Orange Money (obligatoire vers ces moyens). */
    reference: z
      .string()
      .trim()
      .max(60)
      .optional()
      .transform((v) => (v ? v : undefined)),
    reason: reasonText,
    comment: z
      .string()
      .trim()
      .max(280)
      .optional()
      .transform((v) => (v ? v : undefined)),
    /** Validation sur place quand les espèces baissent. */
    approver: cosignerSchema.nullable().default(null),
  })
  .strict()
  .refine((d) => d.fromMethod !== d.toMethod, {
    message: 'Choisissez un autre moyen que celui d’origine',
    path: ['toMethod'],
  })
  .refine((d) => !PAYMENT_REFERENCE_REQUIRED[d.toMethod] || !!d.reference, {
    message: 'Notez la référence de la transaction',
    path: ['reference'],
  })
  .refine((d) => d.reason !== OTHER_REASON || !!d.comment, {
    message: 'Précisez le motif « Autre » dans le commentaire',
    path: ['comment'],
  });
export type PaymentCorrectionInput = z.infer<typeof paymentCorrectionInputSchema>;

/** Les espèces attendues baissent : validation sur place par une autre personne. */
export const correctionLowersCash = (from: SettlementMethod, to: SettlementMethod): boolean =>
  from === 'cash' && to !== 'cash';

/** Paiements d'un ticket après corrections (le crédit n'est jamais corrigé ici). */
export function correctedPayments(
  original: Partial<Record<SettlementMethod, number>>,
  corrections: readonly {
    fromMethod: SettlementMethod;
    toMethod: SettlementMethod;
    amountXof: number;
  }[],
): Partial<Record<SettlementMethod, number>> {
  const out: Partial<Record<SettlementMethod, number>> = { ...original };
  for (const c of corrections) {
    out[c.fromMethod] = (out[c.fromMethod] ?? 0) - c.amountXof;
    out[c.toMethod] = (out[c.toMethod] ?? 0) + c.amountXof;
  }
  for (const m of SETTLEMENT_METHODS) if (!out[m]) delete out[m];
  return out;
}
