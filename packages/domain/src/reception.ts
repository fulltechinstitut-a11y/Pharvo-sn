import { z } from 'zod';
import { expiryStatus } from './stock';

/**
 * Réceptions fournisseurs et retours (PRD F-02, F-07 ; CDC §11, parcours 6).
 * Parcours : document → quantités → lots et péremptions → écarts → validation → mouvements de
 * stock « réception ». Un brouillon ne touche jamais au stock ; seule la validation le fait.
 * La dette fournisseur reste indicative tant que les règles comptables ne sont pas validées.
 */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const day = z.string().regex(DATE_RE, 'Date attendue au format AAAA-MM-JJ');
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .default(null)
    .transform((v) => (v ? v : null));
const qty = z.number().int().min(0).max(1_000_000);

// --- Fournisseurs ----------------------------------------------------------------------------

export const supplierInputSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    phone: optionalText(40),
    email: z
      .string()
      .trim()
      .max(120)
      .email('Adresse e-mail invalide')
      .nullable()
      .default(null)
      .or(z.literal('').transform(() => null)),
    address: optionalText(200),
    notes: optionalText(500),
  })
  .strict();
export type SupplierInput = z.infer<typeof supplierInputSchema>;

// --- Réceptions --------------------------------------------------------------------------------

export const RECEPTION_STATUSES = ['draft', 'validated', 'cancelled'] as const;
export type ReceptionStatus = (typeof RECEPTION_STATUSES)[number];

export const RECEPTION_STATUS_LABELS: Record<ReceptionStatus, string> = {
  draft: 'Brouillon',
  validated: 'Validée',
  cancelled: 'Annulée',
};

export const receptionLineInputSchema = z
  .object({
    productId: z.string().uuid(),
    /** Quantité figurant sur le bon (0 si le produit n'était pas attendu). */
    expectedQty: qty,
    /** Quantité physiquement livrée, abîmée comprise. */
    receivedQty: qty,
    /** Partie abîmée de la quantité livrée : elle n'entre pas en stock. */
    damagedQty: qty.default(0),
    lotNumber: optionalText(40),
    expiresOn: day.nullable().default(null),
    purchasePriceXof: z.number().int().min(0).max(100_000_000).nullable().default(null),
  })
  .strict();
export type ReceptionLineInput = z.infer<typeof receptionLineInputSchema>;

export const receptionInputSchema = z
  .object({
    supplierId: z.string().uuid(),
    /** Numéro du bon de livraison ou de la facture du fournisseur. */
    deliveryRef: z.string().trim().min(1).max(60),
    documentDate: day,
    notes: optionalText(500),
    lines: z.array(receptionLineInputSchema).max(200).default([]),
  })
  .strict();
export type ReceptionInput = z.infer<typeof receptionInputSchema>;

export interface LineGaps {
  /** Quantité qui entre en stock : livrée moins abîmée. */
  accepted: number;
  /** Attendu non livré. */
  shortage: number;
  /** Livré sans être attendu (ou au-delà). */
  surplus: number;
  damaged: number;
}

/** Écarts d'une ligne de réception (attendu / reçu / abîmé). */
export function lineGaps(line: {
  expectedQty: number;
  receivedQty: number;
  damagedQty: number;
}): LineGaps {
  const damaged = Math.min(line.damagedQty, line.receivedQty);
  return {
    accepted: line.receivedQty - damaged,
    shortage: Math.max(line.expectedQty - line.receivedQty, 0),
    surplus: Math.max(line.receivedQty - line.expectedQty, 0),
    damaged,
  };
}

export function hasGap(g: LineGaps): boolean {
  return g.shortage > 0 || g.surplus > 0 || g.damaged > 0;
}

/**
 * Problèmes qui empêchent de valider une ligne (vide si la ligne est valable).
 * Un lot déjà périmé ne peut pas entrer en stock (F-04).
 */
export function lineProblems(
  line: Pick<
    ReceptionLineInput,
    'expectedQty' | 'receivedQty' | 'damagedQty' | 'lotNumber' | 'expiresOn'
  >,
  today: string,
): string[] {
  const problems: string[] = [];
  if (line.damagedQty > line.receivedQty) {
    problems.push('La quantité abîmée dépasse la quantité reçue');
  }
  if (line.expectedQty === 0 && line.receivedQty === 0) {
    problems.push('Ligne vide : ni attendu ni reçu');
  }
  const { accepted } = lineGaps(line);
  if (accepted > 0) {
    if (!line.lotNumber) problems.push('Numéro de lot manquant');
    if (!line.expiresOn) problems.push('Date de péremption manquante');
    else if (expiryStatus(line.expiresOn, today, 0) === 'expired') {
      problems.push('Lot déjà périmé : il ne peut pas entrer en stock');
    }
  }
  return problems;
}

export interface ReceptionTotals {
  lines: number;
  expected: number;
  received: number;
  accepted: number;
  damaged: number;
  shortage: number;
  surplus: number;
  linesWithGap: number;
  /** Valeur d'achat des quantités entrées en stock (lignes sans prix comptées à 0). */
  acceptedValueXof: number;
  /** Lignes entrées en stock sans prix d'achat. */
  linesWithoutPrice: number;
}

export function receptionTotals(
  lines: readonly Pick<
    ReceptionLineInput,
    'expectedQty' | 'receivedQty' | 'damagedQty' | 'purchasePriceXof'
  >[],
): ReceptionTotals {
  const t: ReceptionTotals = {
    lines: lines.length,
    expected: 0,
    received: 0,
    accepted: 0,
    damaged: 0,
    shortage: 0,
    surplus: 0,
    linesWithGap: 0,
    acceptedValueXof: 0,
    linesWithoutPrice: 0,
  };
  for (const l of lines) {
    const g = lineGaps(l);
    t.expected += l.expectedQty;
    t.received += l.receivedQty;
    t.accepted += g.accepted;
    t.damaged += g.damaged;
    t.shortage += g.shortage;
    t.surplus += g.surplus;
    if (hasGap(g)) t.linesWithGap += 1;
    if (g.accepted > 0) {
      if (l.purchasePriceXof === null) t.linesWithoutPrice += 1;
      else t.acceptedValueXof += g.accepted * l.purchasePriceXof;
    }
  }
  return t;
}

// --- Retours fournisseurs ------------------------------------------------------------------

export const supplierReturnInputSchema = z
  .object({
    supplierId: z.string().uuid(),
    /** Référence du bon de retour, si le fournisseur en fournit une. */
    returnRef: optionalText(60),
    reason: z.string().trim().min(3).max(500),
    lines: z
      .array(
        z
          .object({
            lotId: z.string().uuid(),
            /** Quantité retournée, positive (le mouvement de stock sera négatif). */
            quantity: z.number().int().min(1).max(1_000_000),
          })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict();
export type SupplierReturnInput = z.infer<typeof supplierReturnInputSchema>;
