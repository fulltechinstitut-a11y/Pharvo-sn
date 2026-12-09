import { z } from 'zod';
import { PAYMENT_METHOD_LABELS, PAYMENT_REFERENCE_REQUIRED, SETTLEMENT_METHODS } from './sales';

/**
 * Crédit client (sprint S6b-1, ADR-0012). Un client identifié peut laisser une partie d'une vente
 * à crédit, dans la limite de son plafond ; au-delà, un pharmacien habilité valide. Le client
 * rembourse plus tard, à n'importe quelle caisse ouverte. Le solde n'est jamais saisi : il est
 * la somme des ventes à crédit moins les remboursements.
 */

export const MAX_CREDIT_LIMIT_XOF = 10_000_000;
export const CREDIT_DEFAULT_LIMIT_XOF = 0;
export const CREDIT_OVERDUE_DAYS_DEFAULT = 30;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .default(null)
    .transform((v) => (v ? v : null));

/** Numéro sénégalais ou international : chiffres, espaces, « + » ; au moins 7 chiffres. */
export const phoneSchema = z
  .string()
  .trim()
  .max(20)
  .regex(/^\+?[\d\s.-]+$/, 'Numéro de téléphone invalide')
  .refine((v) => v.replace(/\D/g, '').length >= 7, 'Numéro de téléphone trop court');

export const customerInputSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Nom trop court').max(80),
    phone: phoneSchema,
    address: optionalText(120),
    idNumber: optionalText(40),
  })
  .strict();
export type CustomerInput = z.infer<typeof customerInputSchema>;

export const customerCreditLimitSchema = z
  .object({
    creditLimitXof: z.number().int().min(0).max(MAX_CREDIT_LIMIT_XOF),
    reason: z.string().trim().min(3, 'Motif obligatoire').max(200),
  })
  .strict();

export const creditSettingsSchema = z
  .object({
    /** Plafond proposé à la création d'une fiche client. */
    defaultLimitXof: z.number().int().min(0).max(MAX_CREDIT_LIMIT_XOF),
    /** Une dette non soldée depuis plus de ce nombre de jours est « en retard ». */
    overdueDays: z.number().int().min(1).max(365),
  })
  .strict();
export type CreditSettings = z.infer<typeof creditSettingsSchema>;

export const creditRepaymentSchema = z
  .object({
    /** Identifiant choisi par le poste : renvoyer le même remboursement ne l'enregistre qu'une fois. */
    clientRepaymentId: z.string().uuid(),
    method: z.enum(SETTLEMENT_METHODS),
    amountXof: z.number().int().min(1).max(MAX_CREDIT_LIMIT_XOF),
    reference: optionalText(60),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (PAYMENT_REFERENCE_REQUIRED[v.method] && !v.reference) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reference'],
        message: `Référence ${PAYMENT_METHOD_LABELS[v.method]} obligatoire`,
      });
    }
  });
export type CreditRepaymentInput = z.infer<typeof creditRepaymentSchema>;

/** Crédit encore disponible (jamais négatif). */
export function creditAvailable(limitXof: number, balanceXof: number): number {
  return Math.max(0, limitXof - balanceXof);
}

/** Le crédit demandé dépasse-t-il le plafond du client ? */
export function exceedsLimit(limitXof: number, balanceXof: number, creditXof: number): boolean {
  return balanceXof + creditXof > limitXof;
}

/**
 * Date de la plus ancienne vente à crédit pas encore remboursée : les remboursements soldent
 * d'abord les dettes les plus anciennes. `null` si le client ne doit rien.
 */
export function oldestUnpaidAt(
  debts: readonly { at: string; amountXof: number }[],
  repaidXof: number,
): string | null {
  let left = repaidXof;
  for (const d of [...debts].sort((a, b) => a.at.localeCompare(b.at))) {
    if (left >= d.amountXof) {
      left -= d.amountXof;
      continue;
    }
    return d.at;
  }
  return null;
}

/** Retard : dette non soldée depuis plus de `overdueDays` jours. */
export function isOverdue(oldestUnpaid: string | null, overdueDays: number, at: Date): boolean {
  if (!oldestUnpaid) return false;
  return at.getTime() - new Date(oldestUnpaid).getTime() > overdueDays * 86_400_000;
}
