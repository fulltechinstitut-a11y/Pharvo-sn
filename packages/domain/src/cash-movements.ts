import { z } from 'zod';
import { MAX_DRAWER_XOF } from './cash';
import { OTHER_REASON } from './reversal';

/**
 * Entrées, sorties et dépôts de caisse (PRD Epic E, B-04 ; ADR-0020).
 * Décisions de la titulaire (2026-12-11) : trois types de mouvement, motif obligatoire ; une
 * sortie ou un dépôt au-delà de 5 000 F (réglable par l'officine et par rôle) est validé sur place
 * par une autre personne habilitée (identifiant + PIN). Une entrée n'en demande pas : une fausse
 * entrée crée un manque au comptage, elle ne le cache pas. Permission dédiée « cash_movement ».
 */

export const CASH_MOVEMENT_KINDS = ['in', 'out', 'deposit'] as const;
export type CashMovementKind = (typeof CASH_MOVEMENT_KINDS)[number];
export const CASH_MOVEMENT_KIND_LABELS: Record<CashMovementKind, string> = {
  in: 'Entrée',
  out: 'Sortie',
  deposit: 'Dépôt (coffre ou banque)',
};

export const DEFAULT_CASH_MOVEMENT_REASONS: Record<CashMovementKind, string[]> = {
  in: ['Apport de monnaie', 'Complément de fonds', OTHER_REASON],
  out: ['Petite dépense', 'Achat de fournitures', 'Monnaie pour une autre caisse', OTHER_REASON],
  deposit: ['Dépôt au coffre', 'Versement à la banque', OTHER_REASON],
};

export const CASH_MOVEMENT_SECOND_APPROVAL_DEFAULT_XOF = 5_000;

const reasonText = z.string().trim().min(2).max(60);
const reasonList = z
  .array(reasonText)
  .min(1)
  .max(20)
  .refine((r) => new Set(r).size === r.length, 'Un motif figure deux fois');

export const cashMovementSettingsSchema = z
  .object({
    /** Sortie ou dépôt : seconde validation au-delà de ce montant (sauf seuil propre au rôle). */
    outAboveXof: z.number().int().min(0).max(MAX_DRAWER_XOF),
    reasons: z.object({ in: reasonList, out: reasonList, deposit: reasonList }).strict(),
  })
  .strict();
export type CashMovementSettings = z.infer<typeof cashMovementSettingsSchema>;

export const DEFAULT_CASH_MOVEMENT_SETTINGS: CashMovementSettings = {
  outAboveXof: CASH_MOVEMENT_SECOND_APPROVAL_DEFAULT_XOF,
  reasons: {
    in: [...DEFAULT_CASH_MOVEMENT_REASONS.in],
    out: [...DEFAULT_CASH_MOVEMENT_REASONS.out],
    deposit: [...DEFAULT_CASH_MOVEMENT_REASONS.deposit],
  },
};

/** Réglages enregistrés, complétés par les valeurs par défaut. */
export function cashMovementSettingsOf(raw: unknown): CashMovementSettings {
  const r = raw && typeof raw === 'object' ? (raw as Partial<CashMovementSettings>) : {};
  const merged = {
    ...DEFAULT_CASH_MOVEMENT_SETTINGS,
    ...r,
    reasons: { ...DEFAULT_CASH_MOVEMENT_SETTINGS.reasons, ...(r.reasons ?? {}) },
  };
  const parsed = cashMovementSettingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : DEFAULT_CASH_MOVEMENT_SETTINGS;
}

const cosignerSchema = z
  .object({ login: z.string().trim().min(1).max(40), secret: z.string().min(1).max(200) })
  .strict();

/** Mouvement saisi au poste, dans la session de caisse ouverte de son auteur. */
export const cashMovementInputSchema = z
  .object({
    /** Identifiant choisi par le poste : un renvoi ne crée pas de doublon. */
    clientMovementId: z.string().uuid(),
    kind: z.enum(CASH_MOVEMENT_KINDS),
    amountXof: z.number().int().min(1).max(MAX_DRAWER_XOF),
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
  .refine((d) => d.reason !== OTHER_REASON || !!d.comment, {
    message: 'Précisez le motif « Autre » dans le commentaire',
    path: ['comment'],
  });
export type CashMovementInput = z.infer<typeof cashMovementInputSchema>;

/** L'argent quitte le tiroir : sortie ou dépôt. */
export const isCashOutflow = (kind: CashMovementKind): boolean => kind !== 'in';

/**
 * Seconde validation exigée ? Jamais pour une entrée ; pour une sortie ou un dépôt, au-delà du
 * seuil (celui du rôle s'il en fixe un, sinon celui de l'officine).
 */
export function cashMovementNeedsApproval(
  kind: CashMovementKind,
  amountXof: number,
  thresholdXof: number,
): boolean {
  return isCashOutflow(kind) && amountXof > thresholdXof;
}

/** Totaux des mouvements d'une session, tels qu'ils entrent dans le fonds théorique. */
export interface CashMovementTotals {
  count: number;
  inXof: number;
  outXof: number;
  depositsXof: number;
}

export const emptyCashMovementTotals = (): CashMovementTotals => ({
  count: 0,
  inXof: 0,
  outXof: 0,
  depositsXof: 0,
});
