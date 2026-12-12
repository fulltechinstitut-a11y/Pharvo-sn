import { z } from 'zod';
import type { SyncStatus } from './operation';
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
