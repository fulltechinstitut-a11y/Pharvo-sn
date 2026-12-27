import { z } from 'zod';
import { positionCodeSchema } from './aisles';
import { locationSchema } from './inventory';
import type { PermissionAction } from './permissions';

/**
 * Catalogue et stock (PRD Epic F, CDC §11).
 * Le stock n'est jamais saisi : il est la somme des mouvements typés de chaque lot.
 * Toute correction passe par un mouvement motivé et attribué.
 */

/** Types de mouvement. Ceux marqués `manual` sont saisissables depuis le back-office (S4). */
export const MOVEMENT_TYPES = [
  'opening',
  'reception',
  'sale',
  'customer_return',
  'supplier_return',
  'breakage',
  'expiry',
  'inventory',
  'transfer',
  'adjustment',
] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];

export type MovementDirection = 'in' | 'out' | 'both';

export interface MovementRule {
  label: string;
  direction: MovementDirection;
  /** Saisissable manuellement dans le back-office ; sinon produit par un autre parcours. */
  manual: boolean;
  /** Action requise sur le module `stock` pour une saisie manuelle. */
  action: PermissionAction;
  /** Autorisé sur un lot périmé (retrait, casse, correction). */
  allowedOnExpiredLot: boolean;
  /** Motif obligatoire. */
  reasonRequired: boolean;
  description: string;
}

export const MOVEMENT_RULES: Record<MovementType, MovementRule> = {
  opening: {
    label: 'Reprise de stock initial',
    direction: 'in',
    manual: true,
    action: 'create',
    allowedOnExpiredLot: false,
    reasonRequired: false,
    description: 'Stock présent à la mise en service de PHARVO.',
  },
  reception: {
    label: 'Réception fournisseur',
    direction: 'in',
    manual: false,
    action: 'create',
    allowedOnExpiredLot: false,
    reasonRequired: false,
    description: 'Entrée issue d’une réception fournisseur (sprint S5).',
  },
  sale: {
    label: 'Vente',
    direction: 'out',
    manual: false,
    action: 'create',
    allowedOnExpiredLot: false,
    reasonRequired: false,
    description: 'Sortie issue d’une vente validée (sprint S6).',
  },
  customer_return: {
    label: 'Retour client',
    direction: 'in',
    manual: false,
    action: 'create',
    allowedOnExpiredLot: false,
    reasonRequired: true,
    description: 'Retour lié à une vente (sprint S9).',
  },
  supplier_return: {
    label: 'Retour fournisseur',
    direction: 'out',
    manual: false,
    action: 'create',
    allowedOnExpiredLot: true,
    reasonRequired: true,
    description: 'Sortie liée à un bon de retour (sprint S5).',
  },
  breakage: {
    label: 'Casse',
    direction: 'out',
    manual: true,
    action: 'create',
    allowedOnExpiredLot: true,
    reasonRequired: true,
    description: 'Produit abîmé ou détruit.',
  },
  expiry: {
    label: 'Retrait de lot périmé',
    direction: 'out',
    manual: true,
    action: 'create',
    allowedOnExpiredLot: true,
    reasonRequired: true,
    description: 'Sortie d’un lot arrivé à péremption.',
  },
  inventory: {
    label: 'Écart d’inventaire',
    direction: 'both',
    manual: false,
    action: 'validate',
    allowedOnExpiredLot: true,
    reasonRequired: true,
    description: 'Écart validé lors d’un inventaire (sprint S12).',
  },
  transfer: {
    label: 'Transfert',
    direction: 'both',
    manual: false,
    action: 'create',
    allowedOnExpiredLot: false,
    reasonRequired: true,
    description: 'Entre zones ou officines (V2).',
  },
  adjustment: {
    label: 'Régularisation',
    direction: 'both',
    manual: true,
    action: 'create',
    allowedOnExpiredLot: true,
    reasonRequired: true,
    description:
      'Correction motivée. Sans « Stock — Valider » ou au-delà du seuil, elle attend la validation d’une autre personne.',
  },
};

export const MANUAL_MOVEMENT_TYPES = MOVEMENT_TYPES.filter((t) => MOVEMENT_RULES[t].manual);

/** Vérifie le signe d'une quantité selon le sens du mouvement. */
export function quantityMatchesDirection(type: MovementType, quantity: number): boolean {
  if (!Number.isSafeInteger(quantity) || quantity === 0) return false;
  const d = MOVEMENT_RULES[type].direction;
  return d === 'both' || (d === 'in' ? quantity > 0 : quantity < 0);
}

// --- Péremption et FEFO ------------------------------------------------------------------

/** Nombre de jours avant péremption à partir duquel un lot est signalé (paramétrable). */
export const DEFAULT_EXPIRY_WARNING_DAYS = 90;

export type ExpiryStatus = 'ok' | 'soon' | 'expired';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Date du jour à Dakar, au format AAAA-MM-JJ. */
export function dakarToday(now: Date = new Date(Date.now())): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Dakar' }).format(now);
}

function dayNumber(date: string): number {
  if (!DATE_RE.test(date)) throw new RangeError(`Date invalide : ${date}`);
  return Date.parse(`${date}T00:00:00Z`) / 86_400_000;
}

/** Jours restants avant péremption (négatif si périmé). Le lot est utilisable jusqu'à sa date incluse. */
export function daysUntilExpiry(expiresOn: string, today: string): number {
  return dayNumber(expiresOn) - dayNumber(today);
}

/**
 * Un lot est périmé dès le lendemain de sa date de péremption.
 * La règle exacte (fin de mois, marge de sécurité) reste « à valider » par le pharmacien référent.
 */
export function expiryStatus(
  expiresOn: string,
  today: string,
  warningDays: number = DEFAULT_EXPIRY_WARNING_DAYS,
): ExpiryStatus {
  const days = daysUntilExpiry(expiresOn, today);
  if (days < 0) return 'expired';
  if (days <= warningDays) return 'soon';
  return 'ok';
}

export interface LotBalance {
  lotId: string;
  expiresOn: string;
  quantity: number;
}

export interface FefoPick {
  lotId: string;
  quantity: number;
}

/**
 * Premier périmé, premier sorti (F-03) : répartit `quantity` sur les lots non périmés,
 * du plus proche de la péremption au plus lointain. Les lots périmés sont exclus (F-04).
 * Renvoie `null` si le stock utilisable est insuffisant.
 */
export function pickFefo(
  lots: readonly LotBalance[],
  quantity: number,
  today: string,
): FefoPick[] | null {
  if (!Number.isSafeInteger(quantity) || quantity <= 0) return null;
  const usable = lots
    .filter((l) => l.quantity > 0 && expiryStatus(l.expiresOn, today, 0) !== 'expired')
    .sort((a, b) => a.expiresOn.localeCompare(b.expiresOn) || a.lotId.localeCompare(b.lotId));
  const picks: FefoPick[] = [];
  let remaining = quantity;
  for (const lot of usable) {
    if (remaining === 0) break;
    const take = Math.min(lot.quantity, remaining);
    picks.push({ lotId: lot.lotId, quantity: take });
    remaining -= take;
  }
  return remaining === 0 ? picks : null;
}

// --- Saisie du catalogue -------------------------------------------------------------------

/** Code-barres : EAN/GTIN, code interne… Lettres, chiffres et tirets. */
export const barcodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9-]{4,32}$/, 'Code-barres : 4 à 32 lettres, chiffres ou tirets');

/** Clé de contrôle GTIN (EAN-8, UPC-A, EAN-13, GTIN-14). */
export function isValidGtin(code: string): boolean {
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(code)) return false;
  const digits = code.split('').map(Number);
  const check = digits.pop()!;
  const sum = digits.reverse().reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

/**
 * Paramètres réglementaires : tous « à valider » par le pharmacien référent.
 * Ils sont enregistrés et affichés, mais n'appliquent encore aucun blocage.
 */
export const regulatorySchema = z
  .object({
    prescriptionRequired: z.boolean().default(false),
    /** Liste (I, II, stupéfiants…) selon la réglementation à valider. */
    list: z.string().trim().max(40).nullable().default(null),
    notes: z.string().trim().max(300).nullable().default(null),
  })
  .strict();
export type Regulatory = z.infer<typeof regulatorySchema>;

export const xofAmountSchema = z.number().int().min(0).max(100_000_000);

export const productInputSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    presentation: z.string().trim().max(120).nullable().default(null),
    familyId: z.string().uuid().nullable().default(null),
    /** Emplacement physique (rayon, réserve…) : sert de zone d'inventaire (ADR-0028). */
    location: locationSchema,
    /** Rayon (ADR-0031) : s'il est choisi, son nom devient l'emplacement du produit. */
    aisleId: z.string().uuid().nullable().default(null),
    /** Position facultative dans le rayon : étagère, niveau, emplacement (ex. E02, N03, P05). */
    shelf: positionCodeSchema,
    shelfLevel: positionCodeSchema,
    slot: positionCodeSchema,
    salePriceXof: xofAmountSchema,
    minStock: z.number().int().min(0).max(1_000_000).default(0),
    /** Au-delà, le produit est signalé en surstock (F-05). `null` : pas de plafond. */
    maxStock: z.number().int().min(1).max(1_000_000).nullable().default(null),
    barcodes: z.array(barcodeSchema).max(10).default([]),
    regulatory: regulatorySchema.default({}),
  })
  .strict();
export type ProductInput = z.infer<typeof productInputSchema>;

/** Le plafond de surstock, s'il existe, doit dépasser le stock minimum. */
export function stockThresholdsProblem(input: {
  minStock: number;
  maxStock: number | null;
}): string | null {
  if (input.maxStock !== null && input.maxStock <= input.minStock) {
    return 'Le stock maximum doit être supérieur au stock minimum';
  }
  return null;
}

export const lotInputSchema = z
  .object({
    productId: z.string().uuid(),
    lotNumber: z.string().trim().min(1).max(40),
    expiresOn: z.string().regex(DATE_RE, 'Date attendue au format AAAA-MM-JJ'),
    purchasePriceXof: xofAmountSchema.nullable().default(null),
    supplierName: z.string().trim().max(120).nullable().default(null),
    receptionRef: z.string().trim().max(60).nullable().default(null),
  })
  .strict();
export type LotInput = z.infer<typeof lotInputSchema>;

export const movementInputSchema = z
  .object({
    type: z.enum(MOVEMENT_TYPES),
    reason: z.string().trim().max(500).nullable().default(null),
    lines: z
      .array(z.object({ lotId: z.string().uuid(), quantity: z.number().int() }).strict())
      .min(1)
      .max(50),
  })
  .strict();
export type MovementInput = z.infer<typeof movementInputSchema>;
