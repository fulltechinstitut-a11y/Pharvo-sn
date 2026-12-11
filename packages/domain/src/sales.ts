import { z } from 'zod';
import { saleDiscountInputSchema } from './pricing';

/**
 * Vente au comptoir (PRD D-01, D-02, F-03, F-04 ; sprints S6a, S6b). Une vente est réglée en
 * totalité, en un ou plusieurs moyens ; la part « crédit client » est due par un client identifié
 * (ADR-0012). Le tiers payant arrive ensuite.
 * Les montants sont des entiers en francs CFA (ADR-0003).
 */

export const PAYMENT_METHODS = ['cash', 'wave', 'orange_money', 'card', 'credit'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** Moyens qui encaissent réellement de l'argent (tous sauf le crédit client). */
export const SETTLEMENT_METHODS = ['cash', 'wave', 'orange_money', 'card'] as const;
export type SettlementMethod = (typeof SETTLEMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'Espèces',
  wave: 'Wave',
  orange_money: 'Orange Money',
  card: 'Carte bancaire',
  credit: 'Crédit client',
};

/**
 * Wave et Orange Money : le caissier vérifie le paiement sur le téléphone du client et note la
 * référence de la transaction. Rien n'est relié automatiquement aux opérateurs.
 */
export const PAYMENT_REFERENCE_REQUIRED: Record<PaymentMethod, boolean> = {
  cash: false,
  wave: true,
  orange_money: true,
  card: false,
  credit: false,
};

export const MAX_SALE_LINES = 100;
export const MAX_LINE_QUANTITY = 1_000;

const xof = z.number().int().min(0).max(100_000_000);

export const saleLineInputSchema = z
  .object({
    productId: z.string().uuid(),
    quantity: z.number().int().min(1).max(MAX_LINE_QUANTITY),
    /** Prix affiché au caissier : refusé s'il ne correspond plus au prix du catalogue. */
    unitPriceXof: xof,
  })
  .strict();

export const salePaymentInputSchema = z
  .object({
    method: z.enum(PAYMENT_METHODS),
    amountXof: xof.min(1),
    reference: z
      .string()
      .trim()
      .max(60)
      .nullable()
      .default(null)
      .transform((v) => (v ? v : null)),
  })
  .strict();

/** Identifiant et code (PIN ou mot de passe) d'un pharmacien qui co-signe. */
export const approverSchema = z
  .object({ login: z.string().trim().min(1).max(40), secret: z.string().min(1).max(200) })
  .strict();

export const saleInputSchema = z
  .object({
    /** Identifiant choisi par le poste : renvoyer la même vente ne l'enregistre qu'une fois. */
    clientSaleId: z.string().uuid(),
    lines: z.array(saleLineInputSchema).min(1).max(MAX_SALE_LINES),
    payments: z.array(salePaymentInputSchema).min(1).max(4),
    /** Espèces remises par le client (pour calculer la monnaie) ; au moins le montant espèces. */
    cashTenderedXof: xof.nullable().default(null),
    /** Client identifié : obligatoire pour une part en crédit. */
    customerId: z.string().uuid().nullable().default(null),
    /** Remise exceptionnelle sur le total du ticket (ADR-0019). */
    discount: saleDiscountInputSchema.nullable().default(null),
    /** Co-signature d'un pharmacien quand le crédit dépasse le plafond du client. */
    creditApprover: approverSchema.nullable().default(null),
    prescription: z
      .object({
        reference: z
          .string()
          .trim()
          .max(60)
          .nullable()
          .default(null)
          .transform((v) => (v ? v : null)),
        /** Co-signature d'un pharmacien quand le caissier n'est pas habilité à valider. */
        approver: approverSchema.nullable().default(null),
      })
      .strict()
      .nullable()
      .default(null),
  })
  .strict();

export type SaleInput = z.infer<typeof saleInputSchema>;
export type SaleLineInput = z.infer<typeof saleLineInputSchema>;
export type SalePaymentInput = z.infer<typeof salePaymentInputSchema>;

export function lineTotal(line: Pick<SaleLineInput, 'quantity' | 'unitPriceXof'>): number {
  return line.quantity * line.unitPriceXof;
}

export function saleTotal(lines: readonly Pick<SaleLineInput, 'quantity' | 'unitPriceXof'>[]) {
  return lines.reduce((sum, l) => sum + lineTotal(l), 0);
}

export interface PaymentCheck {
  total: number;
  paid: number;
  cash: number;
  /** Part laissée à crédit au client. */
  credit: number;
  /** Monnaie à rendre (espèces remises − part espèces). */
  change: number;
  problems: string[];
}

/**
 * Contrôle des paiements d'une vente payée comptant : la somme des moyens égale exactement le
 * total ; un seul paiement par moyen ; la monnaie ne se rend que sur les espèces.
 */
export function checkPayments(
  total: number,
  payments: readonly Pick<SalePaymentInput, 'method' | 'amountXof' | 'reference'>[],
  cashTenderedXof: number | null,
  customerId: string | null = null,
): PaymentCheck {
  const problems: string[] = [];
  const paid = payments.reduce((s, p) => s + p.amountXof, 0);
  const cash = payments.filter((p) => p.method === 'cash').reduce((s, p) => s + p.amountXof, 0);
  const credit = payments.filter((p) => p.method === 'credit').reduce((s, p) => s + p.amountXof, 0);
  if (credit > 0 && !customerId) problems.push('Choisissez le client pour la part à crédit');
  const methods = payments.map((p) => p.method);
  if (new Set(methods).size !== methods.length)
    problems.push('Un même moyen de paiement est saisi deux fois');
  for (const p of payments) {
    if (PAYMENT_REFERENCE_REQUIRED[p.method] && !p.reference?.trim()) {
      problems.push(`Référence ${PAYMENT_METHOD_LABELS[p.method]} obligatoire`);
    }
  }
  if (paid !== total) {
    problems.push(
      paid < total
        ? `Il manque ${total - paid} F pour régler la vente`
        : `Les paiements dépassent le total de ${paid - total} F`,
    );
  }
  let change = 0;
  if (cashTenderedXof !== null) {
    if (cash === 0) problems.push('Espèces remises sans paiement en espèces');
    else if (cashTenderedXof < cash)
      problems.push('Les espèces remises sont inférieures à la part en espèces');
    else change = cashTenderedXof - cash;
  }
  return { total, paid, cash, credit, change, problems };
}
