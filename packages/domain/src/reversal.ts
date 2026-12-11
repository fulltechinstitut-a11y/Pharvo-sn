import { z } from 'zod';
import type { PaymentMethod } from './sales';

/**
 * Annulations et retours de vente (PRD Epic E, ADR-0018). Une vente n'est jamais modifiée : elle
 * est compensée par une contre-opération liée, motivée, attribuée et validée selon les droits.
 * Les règles (délai, seuil, motifs) sont des réglages de l'officine, jamais codées en dur.
 */

export const REVERSAL_KINDS = ['cancel', 'return'] as const;
export type ReversalKind = (typeof REVERSAL_KINDS)[number];
export const REVERSAL_KIND_LABELS: Record<ReversalKind, string> = {
  cancel: 'Annulation du ticket',
  return: 'Retour / remboursement',
};

export const SENSITIVE_REQUEST_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type SensitiveRequestStatus = (typeof SENSITIVE_REQUEST_STATUSES)[number];
export const SENSITIVE_REQUEST_STATUS_LABELS: Record<SensitiveRequestStatus, string> = {
  pending: 'En attente de validation',
  approved: 'Validée',
  rejected: 'Refusée',
};

/** Motif qui impose un commentaire. */
export const OTHER_REASON = 'Autre';

export const DEFAULT_REVERSAL_REASONS = [
  'Erreur de saisie',
  'Mauvais produit délivré',
  'Erreur de prix',
  'Produit non conforme',
  'Client a changé d’avis',
  OTHER_REASON,
] as const;

export const REVERSAL_WINDOW_DAYS_DEFAULT = 7;
export const REVERSAL_SECOND_APPROVAL_DEFAULT_XOF = 10_000;

const reasonText = z
  .string()
  .trim()
  .min(2, 'Motif trop court')
  .max(60, 'Motif trop long (60 caractères au plus)');

export const reversalSettingsSchema = z.object({
  /** Délai pendant lequel un ticket peut être annulé ou remboursé. */
  windowDays: z.number().int().min(1, 'Au moins 1 jour').max(365, '365 jours au plus'),
  /** Au-delà, une autre personne doit valider (si le rôle ne fixe pas son propre seuil). */
  secondApprovalAboveXof: z.number().int().min(0).max(100_000_000),
  /** Motifs proposés ; « Autre » impose un commentaire. */
  reasons: z
    .array(reasonText)
    .min(1, 'Au moins un motif')
    .max(20, '20 motifs au plus')
    .refine((r) => new Set(r.map((x) => x.toLowerCase())).size === r.length, {
      message: 'Deux motifs identiques',
    }),
});
export type ReversalSettings = z.infer<typeof reversalSettingsSchema>;

export const DEFAULT_REVERSAL_SETTINGS: ReversalSettings = {
  windowDays: REVERSAL_WINDOW_DAYS_DEFAULT,
  secondApprovalAboveXof: REVERSAL_SECOND_APPROVAL_DEFAULT_XOF,
  reasons: [...DEFAULT_REVERSAL_REASONS],
};

/** Lit les réglages enregistrés ; valeurs par défaut pour ce qui manque ou est invalide. */
export function reversalSettingsOf(raw: unknown): ReversalSettings {
  const parsed = reversalSettingsSchema.partial().safeParse(raw ?? {});
  return { ...DEFAULT_REVERSAL_SETTINGS, ...(parsed.success ? parsed.data : {}) };
}

export const reversalRequestSchema = z
  .object({
    /** Identifiant choisi par le poste : renvoyer la même demande ne la crée pas deux fois. */
    clientRequestId: z.string().uuid(),
    kind: z.enum(REVERSAL_KINDS),
    /** Retour : lignes du ticket et quantités rendues. Annulation : tout le ticket. */
    lines: z
      .array(
        z.object({
          lineNo: z.number().int().positive(),
          quantity: z.number().int().positive('Quantité à rendre invalide'),
        }),
      )
      .max(200)
      .optional(),
    reason: reasonText,
    comment: z
      .string()
      .trim()
      .max(280, 'Commentaire trop long (280 caractères au plus)')
      .optional(),
  })
  .superRefine((v, ctx) => {
    if (v.kind === 'return' && (!v.lines || v.lines.length === 0)) {
      ctx.addIssue({ code: 'custom', path: ['lines'], message: 'Choisissez les produits rendus' });
    }
    if (v.kind === 'cancel' && v.lines?.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['lines'],
        message: 'Une annulation porte sur tout le ticket',
      });
    }
    if (v.lines && new Set(v.lines.map((l) => l.lineNo)).size !== v.lines.length) {
      ctx.addIssue({ code: 'custom', path: ['lines'], message: 'Ligne en double' });
    }
    if (v.reason === OTHER_REASON && !v.comment) {
      ctx.addIssue({
        code: 'custom',
        path: ['comment'],
        message: 'Précisez le motif dans le commentaire',
      });
    }
  });
export type ReversalRequestInput = z.infer<typeof reversalRequestSchema>;

export const sensitiveDecisionSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    comment: z.string().trim().max(280).optional(),
  })
  .refine((v) => v.decision === 'approve' || !!v.comment, {
    message: 'Indiquez pourquoi la demande est refusée',
    path: ['comment'],
  });
export type SensitiveDecisionInput = z.infer<typeof sensitiveDecisionSchema>;

/** Ligne du ticket d'origine, avec ce qui a déjà été rendu. */
export interface ReversibleLine {
  lineNo: number;
  productName: string;
  quantity: number;
  unitPriceXof: number;
  /** Quantité déjà rendue (contre-opérations validées ou en attente). */
  reversedQuantity: number;
}

export interface ReversalLinePlan {
  lineNo: number;
  productName: string;
  quantity: number;
  amountXof: number;
}

/**
 * Lignes rendues et montant. Annulation : tout ce qui n'a pas encore été rendu.
 * Lève une erreur lisible si la demande dépasse ce qui reste.
 */
export function planReversal(
  kind: ReversalKind,
  sale: readonly ReversibleLine[],
  requested: readonly { lineNo: number; quantity: number }[] | undefined,
): { lines: ReversalLinePlan[]; totalXof: number } {
  const plan: ReversalLinePlan[] = [];
  if (kind === 'cancel') {
    if (sale.some((l) => l.reversedQuantity > 0)) {
      throw new Error('Une partie du ticket a déjà été rendue : faites un retour du reste');
    }
    for (const l of sale) plan.push(lineOf(l, l.quantity));
  } else {
    for (const r of requested ?? []) {
      const l = sale.find((x) => x.lineNo === r.lineNo);
      if (!l) throw new Error(`Ligne ${r.lineNo} absente du ticket`);
      const left = l.quantity - l.reversedQuantity;
      if (r.quantity > left) {
        throw new Error(
          left === 0
            ? `${l.productName} : déjà entièrement rendu`
            : `${l.productName} : ${left} au plus peut encore être rendu`,
        );
      }
      plan.push(lineOf(l, r.quantity));
    }
  }
  if (plan.length === 0) throw new Error('Rien à rendre sur ce ticket');
  return { lines: plan, totalXof: plan.reduce((s, l) => s + l.amountXof, 0) };
}

function lineOf(l: ReversibleLine, quantity: number): ReversalLinePlan {
  return {
    lineNo: l.lineNo,
    productName: l.productName,
    quantity,
    amountXof: quantity * l.unitPriceXof,
  };
}

/** Ordre de remboursement d'un ticket payé de plusieurs façons : la dette d'abord. */
export const REFUND_ORDER: readonly PaymentMethod[] = [
  'credit',
  'cash',
  'card',
  'wave',
  'orange_money',
];

/**
 * Répartit un remboursement sur les moyens de paiement du ticket (même moyen qu'à l'achat),
 * sans dépasser ce qui reste remboursable sur chacun.
 */
export function allocateRefund(
  totalXof: number,
  refundable: Partial<Record<PaymentMethod, number>>,
): Partial<Record<PaymentMethod, number>> {
  const out: Partial<Record<PaymentMethod, number>> = {};
  let left = totalXof;
  for (const m of REFUND_ORDER) {
    const can = Math.max(0, refundable[m] ?? 0);
    const take = Math.min(can, left);
    if (take > 0) {
      out[m] = take;
      left -= take;
    }
  }
  if (left > 0) throw new Error('Le remboursement dépasse ce qui a été payé');
  return out;
}

/** Remboursement fait hors PHARVO (Wave, Orange Money, carte) : à faire par ce moyen. */
export function isExternalRefund(method: PaymentMethod): boolean {
  return method !== 'cash' && method !== 'credit';
}
