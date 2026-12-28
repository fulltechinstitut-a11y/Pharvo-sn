import { z } from 'zod';

/**
 * Caisse H24 (S7, PRD Epic C, ADR-0011).
 * Trois notions distinctes (cahier des charges §3) : la caisse (tiroir physique), la session de
 * caisse (période de responsabilité d'une personne, avec son fonds) et la session utilisateur
 * (connexion). Le fonds théorique est toujours calculé à partir des mouvements, jamais saisi.
 */

/** Coupures en circulation (franc CFA BCEAO). Le 500 existe en billet et en pièce. */
export const CASH_DENOMINATIONS = [
  { key: 'b10000', value: 10_000, label: 'Billet 10 000' },
  { key: 'b5000', value: 5_000, label: 'Billet 5 000' },
  { key: 'b2000', value: 2_000, label: 'Billet 2 000' },
  { key: 'b1000', value: 1_000, label: 'Billet 1 000' },
  { key: 'b500', value: 500, label: 'Billet 500' },
  { key: 'p500', value: 500, label: 'Pièce 500' },
  { key: 'p250', value: 250, label: 'Pièce 250' },
  { key: 'p200', value: 200, label: 'Pièce 200' },
  { key: 'p100', value: 100, label: 'Pièce 100' },
  { key: 'p50', value: 50, label: 'Pièce 50' },
  { key: 'p25', value: 25, label: 'Pièce 25' },
  { key: 'p10', value: 10, label: 'Pièce 10' },
  { key: 'p5', value: 5, label: 'Pièce 5' },
] as const;
export type DenominationKey = (typeof CASH_DENOMINATIONS)[number]['key'];
const DENOMINATION_KEYS = CASH_DENOMINATIONS.map((d) => d.key) as [
  DenominationKey,
  ...DenominationKey[],
];

/** Nombre de billets / pièces par coupure ; les coupures absentes valent 0. */
export const cashCountSchema = z.record(
  z.enum(DENOMINATION_KEYS),
  z.number().int().min(0).max(100_000),
);
export type CashCount = z.infer<typeof cashCountSchema>;

/** Total d'un comptage par coupure. */
export function countTotal(count: CashCount): number {
  return CASH_DENOMINATIONS.reduce((s, d) => s + d.value * (count[d.key] ?? 0), 0);
}

/** Plafond raisonnable d'un tiroir (protège des fautes de frappe : un zéro de trop). */
export const MAX_DRAWER_XOF = 50_000_000;

const amount = z.number().int().min(0).max(MAX_DRAWER_XOF);

/**
 * Montant déclaré : le total seul, ou le détail par coupure (optionnel). Avec un détail, le
 * total doit lui correspondre exactement.
 */
function declared<T extends z.ZodRawShape>(shape: T, field: 'floatXof' | 'countedXof') {
  return z
    .object({ ...shape, count: cashCountSchema.nullable().default(null) })
    .superRefine((v, ctx) => {
      const total = (v as Record<string, unknown>)[field] as number;
      if (v.count && countTotal(v.count) !== total) {
        ctx.addIssue({
          code: 'custom',
          path: [field],
          message: `Le détail par coupure fait ${countTotal(v.count)} F, pas ${total} F`,
        });
      }
    });
}

export const openCashSessionSchema = declared(
  {
    /** Identifiant choisi par le poste : un renvoi n'ouvre pas deux sessions. */
    clientSessionId: z.string().uuid(),
    drawerId: z.string().uuid(),
    /** Depuis le back-office : poste de caisse où la personne va vendre (ADR-0034). */
    deviceId: z.string().uuid().optional(),
    floatXof: amount,
  },
  'floatXof',
);
export type OpenCashSessionInput = z.infer<typeof openCashSessionSchema>;

/**
 * Paiements électroniques à rapprocher (S8, ADR-0015) : ils ne sont pas dans le tiroir. À la
 * fermeture ou à la passation, la personne responsable saisit, sans voir le montant attendu, le
 * total vu sur le téléphone marchand (Wave, Orange Money) et sur le relevé du terminal (carte).
 */
export const ELECTRONIC_METHODS = ['wave', 'orange_money', 'card'] as const;
export type ElectronicMethod = (typeof ELECTRONIC_METHODS)[number];
export type ElectronicAmounts = Record<ElectronicMethod, number>;

export const electronicDeclarationSchema = z
  .object({ wave: amount, orange_money: amount, card: amount })
  .strict();

/** Attendu par moyen : ventes encaissées par ce moyen + remboursements de crédit par ce moyen. */
export function expectedElectronic(
  sales: Partial<Record<string, number>>,
  repayments: Partial<Record<string, number>>,
): ElectronicAmounts {
  const out = { wave: 0, orange_money: 0, card: 0 };
  for (const m of ELECTRONIC_METHODS) out[m] = (sales[m] ?? 0) + (repayments[m] ?? 0);
  return out;
}

/** Écart par moyen : déclaré − attendu. */
export function electronicGaps(
  declared: ElectronicAmounts,
  expected: ElectronicAmounts,
): ElectronicAmounts {
  const out = { wave: 0, orange_money: 0, card: 0 };
  for (const m of ELECTRONIC_METHODS) out[m] = declared[m] - expected[m];
  return out;
}

/** Seulement les moyens en écart, ou null s'il n'y en a aucun. */
export function nonZeroGaps(gaps: ElectronicAmounts): Partial<ElectronicAmounts> | null {
  const out: Partial<ElectronicAmounts> = {};
  for (const m of ELECTRONIC_METHODS) if (gaps[m] !== 0) out[m] = gaps[m];
  return Object.keys(out).length ? out : null;
}

/** Comptage des espèces du tiroir (entrant d'une passation : espèces seulement). */
export const cashCountDeclarationSchema = declared(
  {
    countedXof: amount,
    note: z.string().trim().max(300).nullable().default(null),
  },
  'countedXof',
);

/** Fermeture (ou sortie d'une passation) : espèces comptées et paiements électroniques vus. */
export const closeCashSessionSchema = declared(
  {
    countedXof: amount,
    note: z.string().trim().max(300).nullable().default(null),
    electronic: electronicDeclarationSchema.nullable().default(null),
  },
  'countedXof',
);
export type CloseCashSessionInput = z.infer<typeof closeCashSessionSchema>;

export const CASH_DRAWER_STATUSES = ['available', 'maintenance', 'blocked'] as const;
export type CashDrawerStatus = (typeof CASH_DRAWER_STATUSES)[number];
export const CASH_DRAWER_STATUS_LABELS: Record<CashDrawerStatus, string> = {
  available: 'Disponible',
  maintenance: 'En maintenance',
  blocked: 'Bloquée',
};

export const cashDrawerInputSchema = z.object({
  name: z.string().trim().min(1, 'Nom obligatoire').max(40),
});
export const cashDrawerStatusSchema = z.object({
  status: z.enum(CASH_DRAWER_STATUSES),
  reason: z.string().trim().min(3, 'Motif obligatoire (3 caractères minimum)').max(200),
});

/** Réglages de l'officine pour les postes de caisse. */
export const POS_LOCK_MINUTES_DEFAULT = 10;
export const posSettingsSchema = z.object({
  lockMinutes: z.number().int().min(1, '1 minute minimum').max(60, '60 minutes maximum'),
});

/** Mouvements d'espèces d'une session, tels qu'ils sont calculés depuis le journal. */
export interface CashMovements {
  openingFloatXof: number;
  /** Part en espèces des ventes (la monnaie rendue n'est pas comptée : elle ressort aussitôt). */
  cashSalesXof: number;
  /** Remboursements de crédit client reçus en espèces (ADR-0012). */
  creditRepaymentsCashXof?: number;
  /** Entrées / sorties autorisées, remboursements et dépôts : opérations du sprint S9. */
  authorizedInXof?: number;
  cashRefundsXof?: number;
  authorizedOutXof?: number;
  depositsXof?: number;
}

/**
 * Fonds théorique espèces (PRD, formule de référence) :
 * fonds initial + encaissements espèces + entrées autorisées − remboursements espèces
 * − sorties autorisées − dépôts / retraits.
 */
export function expectedCash(m: CashMovements): number {
  return (
    m.openingFloatXof +
    m.cashSalesXof +
    (m.creditRepaymentsCashXof ?? 0) +
    (m.authorizedInXof ?? 0) -
    (m.cashRefundsXof ?? 0) -
    (m.authorizedOutXof ?? 0) -
    (m.depositsXof ?? 0)
  );
}

/** Écart espèces = montant compté − fonds théorique (négatif : il manque de l'argent). */
export function cashGap(countedXof: number, expectedXof: number): number {
  return countedXof - expectedXof;
}
