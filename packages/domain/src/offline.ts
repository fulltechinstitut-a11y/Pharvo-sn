import { z } from 'zod';
import type { SyncStatus } from './operation';
import type { PaymentMethod } from './sales';
import { saleInputSchema } from './sales';

/**
 * Vente hors-ligne et synchronisation (PRD Epic H ; ADR-0023). Décisions de la titulaire
 * (2026-12-12) : la caisse continue sans Internet pour les ventes simples (espèces, Wave,
 * Orange Money, carte, remise sous le seuil) ; ordonnance, crédit client et remise au-delà du
 * seuil restent refusés hors-ligne. Le poste enregistré envoie sa file au nom de la personne qui
 * a vendu (PIN vérifié sur le poste). Une vente qui ne passe plus (dernier article vendu
 * ailleurs) est gardée par le serveur en « conflit » : jamais de résolution automatique.
 */

export const SYNC_STATUS_LABELS: Record<SyncStatus, string> = {
  local: 'En attente d’envoi',
  sent: 'Envoyée',
  confirmed: 'Confirmée',
  rejected: 'Rejetée',
  conflict: 'Conflit à résoudre',
};

/** Identifiant de connexion hors-ligne conservé sur le poste : durée de validité. */
export const OFFLINE_LOGIN_MAX_AGE_DAYS = 7;
/** Après autant de codes faux hors-ligne, la personne doit se reconnecter en ligne. */
export const OFFLINE_PIN_MAX_ATTEMPTS = 5;

/** Vente faite hors-ligne, envoyée plus tard par le poste. */
export const offlineSaleSchema = z
  .object({
    /** Personne qui a vendu (déverrouillée par son PIN sur le poste). */
    userId: z.string().uuid(),
    /** Heure de la vente sur le poste. */
    clientCreatedAt: z.string().datetime({ offset: true }),
    sale: saleInputSchema,
  })
  .strict()
  .superRefine((v, ctx) => {
    const problem = offlineSaleProblem({
      prescription: v.sale.prescription !== null,
      credit: v.sale.customerId !== null || v.sale.payments.some((p) => p.method === 'credit'),
      discountApproval: v.sale.discount?.approver != null,
    });
    if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem, path: ['sale'] });
  });
export type OfflineSaleInput = z.infer<typeof offlineSaleSchema>;

/**
 * Ce qui empêche une vente hors-ligne : chacune de ces ventes demande une validation vérifiée par
 * le serveur. `null` : la vente peut se faire hors-ligne.
 */
export function offlineSaleProblem(v: {
  prescription: boolean;
  credit: boolean;
  discountApproval: boolean;
}): string | null {
  if (v.prescription) return 'Hors-ligne, les produits sur ordonnance ne peuvent pas être vendus.';
  if (v.credit) return 'Hors-ligne, la vente à crédit n’est pas possible.';
  if (v.discountApproval)
    return 'Hors-ligne, une remise au-delà du seuil ne peut pas être validée.';
  return null;
}

/** Réponse du serveur à l'envoi d'une vente hors-ligne. */
export type OfflineSyncResult =
  | { status: 'confirmed'; saleId: string; saleNo: number }
  | { status: 'conflict' | 'rejected'; saleId: string; code: string; message: string };

// --- Résolution au back-office (2e lot du S10, ADR-0024) -----------------------------------

/**
 * Décisions de la titulaire (2026-12-12) : le titulaire, ou une personne ayant le droit
 * « Ventes hors-ligne — Valider », décide ; jamais la personne qui a fait la vente.
 * - Enregistrer : au nom du caissier, dans sa caisse d'origine si elle est encore ouverte, sinon
 *   dans une caisse ouverte choisie. Conflit de stock : une régularisation d'entrée tracée couvre
 *   le manque (la boîte a bien été remise). Ordonnance : seulement par qui peut la valider.
 * - Rejeter : motif obligatoire ; l'argent encaissé reste « encaissé hors-ligne non enregistré »
 *   dans la caisse d'origine et le rapport de journée, pour expliquer l'écart.
 */
export const OFFLINE_DECISIONS = ['recorded', 'rejected'] as const;
export type OfflineDecision = (typeof OFFLINE_DECISIONS)[number];

export const OFFLINE_DECISION_LABELS: Record<OfflineDecision, string> = {
  recorded: 'Enregistrée au back-office',
  rejected: 'Rejetée au back-office',
};

export const offlineRecordSchema = z
  .object({
    /** Caisse ouverte où enregistrer la vente ; `null` : la caisse d'origine. */
    cashSessionId: z.string().uuid().nullable().default(null),
    note: z.string().trim().max(300).nullable().default(null),
  })
  .strict();
export type OfflineRecordInput = z.infer<typeof offlineRecordSchema>;

export const offlineRejectSchema = z
  .object({
    reason: z.string().trim().min(3, 'Motif obligatoire (3 caractères au moins)').max(300),
  })
  .strict();
export type OfflineRejectInput = z.infer<typeof offlineRejectSchema>;

/** Montant encaissé au comptoir pour une vente hors-ligne, et sa part en espèces. */
export function offlineSaleAmounts(payments: { method: PaymentMethod; amountXof: number }[]): {
  totalXof: number;
  cashXof: number;
} {
  let totalXof = 0;
  let cashXof = 0;
  for (const p of payments) {
    totalXof += p.amountXof;
    if (p.method === 'cash') cashXof += p.amountXof;
  }
  return { totalXof, cashXof };
}

/** Manque de stock à couvrir pour enregistrer une vente en conflit. */
export function stockShortage(wanted: number, usable: number): number {
  return Math.max(0, wanted - Math.max(0, usable));
}

/** Vente hors-ligne qui n'a pas pu être enregistrée, telle que montrée au back-office. */
export interface OfflineIssueView {
  id: string;
  status: 'conflict' | 'rejected';
  code: string;
  message: string;
  clientCreatedAt: string;
  receivedAt: string;
  userId: string;
  userName: string;
  deviceName: string;
  totalXof: number;
  cashXof: number;
  payments: { method: PaymentMethod; amountXof: number; reference: string | null }[];
  lines: {
    productId: string;
    productName: string;
    quantity: number;
    unitPriceXof: number;
    prescriptionRequired: boolean;
    /** Stock vendable aujourd'hui (hors lots périmés). */
    usableNow: number;
    shortage: number;
  }[];
  hasDiscount: boolean;
  /** Caisse où l'argent a été encaissé (session ouverte à l'heure de la vente, sur ce poste). */
  origin: { cashSessionId: string; drawerName: string; open: boolean } | null;
  decision: {
    decision: OfflineDecision;
    reason: string | null;
    decidedByName: string;
    decidedAt: string;
    saleNo: number | null;
    adjusted: boolean;
  } | null;
}
