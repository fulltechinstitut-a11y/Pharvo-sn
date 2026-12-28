import { z } from 'zod';
import { MAX_DRAWER_XOF } from './cash';
import { phoneSchema } from './credit';
import { PAYMENT_METHODS, type PaymentMethod } from './sales';

/**
 * Registre des ventes (ADR-0035) : l'équivalent du cahier papier. Il sert au contrôle et ne crée
 * ni vente, ni encaissement, ni mouvement de stock.
 */
const blankToNull = (v: unknown) =>
  v === undefined || (typeof v === 'string' && v.trim() === '') ? null : v;

export const salesRegisterInputSchema = z
  .object({
    /** Identifiant choisi par l'appareil : un renvoi ne crée pas de doublon. */
    clientEntryId: z.string().uuid(),
    day: z.string().date('Date attendue AAAA-MM-JJ'),
    customerName: z.preprocess(blankToNull, z.string().trim().min(2).max(120).nullable()),
    customerPhone: z.preprocess(blankToNull, phoneSchema.nullable()),
    items: z.string().trim().min(2, 'Indiquez les produits vendus').max(500),
    amountXof: z.number().int().min(1).max(MAX_DRAWER_XOF),
    paymentMethod: z.enum(PAYMENT_METHODS),
    saleNo: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).nullable().default(null),
  })
  .strict();
export type SalesRegisterInput = z.infer<typeof salesRegisterInputSchema>;

export const salesRegisterCancelSchema = z
  .object({ reason: z.string().trim().min(3).max(300) })
  .strict();

/** Ticket recopié : retrouvé au même montant, à un autre montant, ou introuvable. */
export type TicketCheck = 'match' | 'different' | 'missing';

export interface SalesRegisterEntry {
  id: string;
  customerName: string | null;
  customerPhone: string | null;
  items: string;
  amountXof: number;
  paymentMethod: PaymentMethod;
  saleNo: number | null;
  ticketCheck: TicketCheck | null;
  createdById: string;
  createdByName: string;
  createdAt: string;
  cancelledAt: string | null;
  cancelledByName: string | null;
  cancelReason: string | null;
}

export interface SalesRegisterDay {
  pharmacyName: string;
  day: string;
  /** Vrai : toute l'officine. Faux : seulement les lignes et les ventes de la personne. */
  everyone: boolean;
  canCancelAll: boolean;
  entries: SalesRegisterEntry[];
  /** Lignes annulées exclues. */
  totals: { count: number; totalXof: number; byMethod: Record<PaymentMethod, number> };
  /** Ventes de PHARVO le même jour, nettes des annulations et retours. */
  sales: { count: number; netXof: number };
}

export interface SalesRegisterDayTotal {
  day: string;
  count: number;
  totalXof: number;
}
