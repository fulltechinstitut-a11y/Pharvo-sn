import { z } from 'zod';
import type { DrillRef } from './dashboard';
import { PAYMENT_METHODS } from './sales';

/**
 * Investigation (S11, 2e lot ; ADR-0026). Décisions de la titulaire (2026-12-12) : un écran
 * séparé, recherche et filtres ; l'historique des opérations sensibles passe par des raccourcis
 * de filtre ; vue comparative par équipe ou shift, sans jamais imputer un écart contesté ;
 * 7 journées par défaut, 92 au plus, 500 résultats affichés.
 */

export const INVESTIGATION_DEFAULT_DAYS = 7;
export const INVESTIGATION_MAX_DAYS = 92;
export const INVESTIGATION_LIMIT = 500;

/** Raccourcis : chacun pré-remplit un filtre de type d'opération. */
export const INVESTIGATION_PRESETS = [
  'price',
  'reversal',
  'discount',
  'payment_correction',
  'cash_movement',
  'stock_regularisation',
  'decision',
] as const;
export type InvestigationPreset = (typeof INVESTIGATION_PRESETS)[number];

export const INVESTIGATION_PRESET_LABELS: Record<InvestigationPreset, string> = {
  price: 'Changements de prix',
  reversal: 'Annulations et remboursements',
  discount: 'Remises',
  payment_correction: 'Corrections de paiement',
  cash_movement: 'Entrées et sorties de caisse',
  stock_regularisation: 'Régularisations de stock',
  decision: 'Validations et refus',
};

/** Types d'opérations du journal couverts par chaque raccourci (`discount` : ventes remisées). */
export const INVESTIGATION_PRESET_TYPES: Record<InvestigationPreset, readonly string[]> = {
  price: ['catalog.price_changed', 'catalog.price_change.request'],
  reversal: ['sale.reversal', 'sale.reversal.request'],
  discount: ['sale.create'],
  payment_correction: ['sale.payment_corrected'],
  cash_movement: ['cash.movement'],
  stock_regularisation: ['stock.adjustment.request', 'stock.movement'],
  decision: ['sensitive.approve', 'sensitive.reject', 'offline_sale.record', 'offline_sale.reject'],
};

export const SYNC_FILTERS = ['all', 'online', 'offline', 'pending'] as const;
export type SyncFilter = (typeof SYNC_FILTERS)[number];

export const SYNC_FILTER_LABELS: Record<SyncFilter, string> = {
  all: 'Tous',
  online: 'Faite en ligne',
  offline: 'Faite hors-ligne, synchronisée',
  pending: 'Hors-ligne, en attente de décision',
};

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date invalide');
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Heure invalide (HH:MM)');
const optional = <T extends z.ZodTypeAny>(s: T) =>
  z.preprocess((v) => (v === '' || v === null ? undefined : v), s.optional());

export const investigationQuerySchema = z.object({
  firstDay: optional(day),
  lastDay: optional(day),
  fromTime: optional(hhmm),
  toTime: optional(hhmm),
  deviceId: optional(z.string().uuid()),
  userId: optional(z.string().uuid()),
  groupId: optional(z.string().uuid()),
  productId: optional(z.string().uuid()),
  method: optional(z.enum(PAYMENT_METHODS)),
  sync: optional(z.enum(SYNC_FILTERS)),
  preset: optional(z.enum(INVESTIGATION_PRESETS)),
  q: optional(z.string().trim().max(80)),
});
export type InvestigationQuery = z.infer<typeof investigationQuerySchema>;

const DAY_MS = 86_400_000;
export const daysBetween = (first: string, last: string) =>
  Math.round((Date.parse(`${last}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / DAY_MS) + 1;
export const shiftDay = (d: string, n: number) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/**
 * Journées de caisse de la recherche : par défaut les 7 qui finissent aujourd'hui. Renvoie une
 * erreur lisible si la période est à l'envers ou dépasse 92 journées.
 */
export function investigationDays(
  q: Pick<InvestigationQuery, 'firstDay' | 'lastDay'>,
  today: string,
): { firstDay: string; lastDay: string } | { error: string } {
  const lastDay =
    q.lastDay ?? (q.firstDay ? shiftDay(q.firstDay, INVESTIGATION_DEFAULT_DAYS - 1) : today);
  const firstDay = q.firstDay ?? shiftDay(lastDay, -(INVESTIGATION_DEFAULT_DAYS - 1));
  const n = daysBetween(firstDay, lastDay);
  if (n < 1) return { error: 'La date de début est après la date de fin' };
  if (n > INVESTIGATION_MAX_DAYS) {
    return { error: `Cherchez sur ${INVESTIGATION_MAX_DAYS} journées au plus` };
  }
  return { firstDay, lastDay };
}

/** Ce que la recherche libre vise, déduit du texte saisi. */
export function searchKind(q: string): 'id' | 'number' | 'text' {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(q)) return 'id';
  if (/^\d[\d\s.]*$/.test(q)) return 'number';
  return 'text';
}

export interface InvestigationRow {
  ref: DrillRef;
  at: string;
  type: string;
  label: string;
  /** N° de ticket, produit, moyen… */
  detail: string | null;
  amountXof: number | null;
  authorName: string;
  deviceName: string | null;
  validatorName: string | null;
  reason: string | null;
  /** Vente faite sans Internet (synchronisée) ou en attente de décision. */
  sync: 'online' | 'offline' | 'pending';
}

export interface InvestigationResult {
  firstDay: string;
  lastDay: string;
  rows: InvestigationRow[];
  /** Plus de résultats que la limite : affiner la recherche. */
  truncated: boolean;
  generatedAt: string;
}

export interface InvestigationOptions {
  users: { id: string; name: string }[];
  devices: { id: string; name: string }[];
  groups: { id: string; name: string }[];
  products: { id: string; name: string }[];
}

export const COMPARE_BY = ['group', 'shift', 'user', 'device'] as const;
export type CompareBy = (typeof COMPARE_BY)[number];

/** Textes du comparatif, communs à l'écran et aux exports. */
export const COMPARE_LABELS: Record<CompareBy, { label: string; note: string }> = {
  group: {
    label: 'Équipe',
    note: 'Chaque opération compte pour l’équipe de son auteur au moment où elle a été faite',
  },
  shift: {
    label: 'Shift',
    note: 'Chaque opération compte pour le shift pendant lequel elle a été faite',
  },
  user: {
    label: 'Personne',
    note: 'Chaque opération compte pour son auteur ; un écart, pour le responsable de la caisse',
  },
  device: {
    label: 'Poste',
    note: 'Chaque opération compte pour le poste où elle a été faite ou demandée ; un écart, pour le poste de la session de caisse',
  },
};

export interface CompareRow {
  /** `null` : opérations hors équipe ou hors shift ; `'unattributed'` : écarts contestés. */
  key: string | null;
  name: string;
  salesCount: number;
  salesXof: number;
  reversalsCount: number;
  reversalsXof: number;
  discountsCount: number;
  discountsXof: number;
  gapsCount: number;
  shortXof: number;
  overXof: number;
}

export interface CompareResult {
  by: CompareBy;
  firstDay: string;
  lastDay: string;
  rows: CompareRow[];
  /** Écarts contestés (passation avec réserve) : jamais imputés. */
  unattributedGaps: { count: number; gapXof: number };
  generatedAt: string;
}
