import type { PaymentMethod } from './sales';
import { cashDayBounds, type Shift } from './shifts';

/**
 * Tableau de bord gérant (PRD Epic G ; ADR-0025). Décisions de la titulaire (2026-12-12) :
 * période par défaut = journée de caisse en cours (ADR-0016), au choix la semaine ou le mois ;
 * mise à jour toutes les minutes. Chaque indicateur affiche sa formule, sa période, sa source et
 * son heure d'actualisation, et s'ouvre en trois clics : total → liste → opération. Un chiffre
 * qui dépend d'opérations non confirmées porte un badge « non définitif ».
 */

export const DASHBOARD_PERIODS = ['day', 'week', 'month'] as const;
export type DashboardPeriodKind = (typeof DASHBOARD_PERIODS)[number];

export const DASHBOARD_PERIOD_LABELS: Record<DashboardPeriodKind, string> = {
  day: 'Journée de caisse',
  week: '7 journées',
  month: 'Mois',
};

const DAY_MS = 86_400_000;
const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/**
 * Bornes d'une période de tableau de bord, en journées de caisse : la journée `day`, les sept
 * journées qui finissent par `day`, ou le mois civil de `day`.
 */
export function dashboardPeriod(
  kind: DashboardPeriodKind,
  day: string,
  shifts: readonly Shift[],
): { firstDay: string; lastDay: string; from: Date; to: Date } {
  let firstDay = day;
  let lastDay = day;
  if (kind === 'week') firstDay = addDays(day, -6);
  if (kind === 'month') {
    firstDay = `${day.slice(0, 7)}-01`;
    const [y, m] = day.split('-').map(Number) as [number, number];
    lastDay = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  }
  return {
    firstDay,
    lastDay,
    from: cashDayBounds(firstDay, shifts).from,
    to: cashDayBounds(lastDay, shifts).to,
  };
}

export const INDICATOR_KEYS = [
  'net_revenue',
  'payments',
  'cash_balance',
  'cash_gaps',
  'operations',
  'stockouts',
  'expiring',
  'open_issues',
  'activity',
] as const;
export type IndicatorKey = (typeof INDICATOR_KEYS)[number];

export interface IndicatorDefinition {
  label: string;
  /** Formule en clair, affichée sous l'indicateur. */
  formula: string;
  /** D'où viennent les chiffres. */
  source: string;
  /** Ce qu'ouvre un clic. */
  drill: string;
  /** Le chiffre porte sur la période choisie ; sinon, c'est l'état actuel. */
  periodic: boolean;
}

/** Les 9 indicateurs du tableau de bord gérant (PRD §12). */
export const INDICATORS: Record<IndicatorKey, IndicatorDefinition> = {
  net_revenue: {
    label: 'Chiffre d’affaires net',
    formula: 'Ventes validées (déjà nettes des remises) − annulations − retours',
    source: 'Tickets enregistrés, annulations et retours appliqués',
    drill: 'Tickets, annulations et retours',
    periodic: true,
  },
  payments: {
    label: 'Encaissements par moyen de paiement',
    formula: 'Somme des paiements des tickets, par moyen, après correction éventuelle',
    source: 'Paiements des tickets (corrigés au besoin)',
    drill: 'Paiements par ticket',
    periodic: true,
  },
  cash_balance: {
    label: 'Solde théorique par caisse',
    formula:
      'Fonds initial + ventes et remboursements de crédit en espèces + entrées − remboursements − sorties − dépôts',
    source: 'Sessions de caisse de la période',
    drill: 'Sessions et leurs mouvements',
    periodic: true,
  },
  cash_gaps: {
    label: 'Écarts de caisse',
    formula: 'Compté − théorique, à chaque fermeture et passation',
    source: 'Fermetures et passations de la période',
    drill: 'Fermetures et passations concernées',
    periodic: true,
  },
  operations: {
    label: 'Ventes, annulations, remboursements',
    formula: 'Nombre et montant par type d’opération',
    source: 'Journal des opérations',
    drill: 'Liste des opérations',
    periodic: true,
  },
  stockouts: {
    label: 'Ruptures',
    formula: 'Produits actifs dont le stock vendable est à zéro ou sous le stock minimum',
    source: 'Stock par lot, hors lots périmés (état actuel)',
    drill: 'Produits et leurs mouvements',
    periodic: false,
  },
  expiring: {
    label: 'Péremptions proches',
    formula: 'Lots en stock périmés ou dont la date est sous le seuil d’alerte',
    source: 'Lots en stock (état actuel)',
    drill: 'Lots concernés',
    periodic: false,
  },
  open_issues: {
    label: 'Anomalies ouvertes',
    formula: 'Écarts de caisse non résolus + ventes hors-ligne à résoudre + validations en attente',
    source: 'Écarts, ventes hors-ligne et demandes (toutes dates)',
    drill: 'Fiches à traiter',
    periodic: false,
  },
  activity: {
    label: 'Activité par équipe / shift',
    formula: 'Ventes rattachées aux sessions de chaque shift, avec leurs auteurs',
    source: 'Ventes et sessions de la période, découpées par shift',
    drill: 'Sessions et auteurs',
    periodic: true,
  },
};

/** Libellés des opérations du journal, pour le détail. */
export const OPERATION_LABELS: Record<string, string> = {
  'sale.create': 'Vente',
  'sale.reversal': 'Annulation / retour',
  'sale.reversal.request': 'Demande d’annulation / retour',
  'sale.payment_corrected': 'Correction du moyen de paiement',
  'cash.session.open': 'Ouverture de caisse',
  'cash.session.close': 'Fermeture de caisse',
  'cash.handover': 'Passation de caisse',
  'cash.movement': 'Entrée / sortie de caisse',
  'cash.anomaly.justify': 'Justification d’écart',
  'cash.anomaly.resolve': 'Résolution d’écart',
  'customer.repayment': 'Remboursement de crédit',
  'stock.movement': 'Mouvement de stock',
  'stock.adjustment.request': 'Demande de régularisation',
  'stock.lot_created': 'Création de lot',
  'inventory.open': 'Ouverture d’inventaire',
  'inventory.count': 'Comptage d’inventaire',
  'inventory.validate': 'Validation d’inventaire',
  'inventory.cancel': 'Abandon d’inventaire',
  'catalog.price_changed': 'Changement de prix',
  'catalog.price_change.request': 'Demande de changement de prix',
  'catalog.aisle_created': 'Création de rayon',
  'catalog.aisle_updated': 'Modification de rayon',
  'catalog.aisle_archived': 'Désactivation de rayon',
  'catalog.aisle_reactivated': 'Réactivation de rayon',
  'sensitive.approve': 'Validation d’une demande',
  'sensitive.reject': 'Refus d’une demande',
  'offline_sale.record': 'Vente hors-ligne enregistrée au back-office',
  'offline_sale.reject': 'Vente hors-ligne rejetée au back-office',
  'reception.validated': 'Réception validée',
  'report.export': 'Export de rapport',
};

export const operationLabel = (type: string) => OPERATION_LABELS[type] ?? type;

/** Ce qu'ouvre une ligne de détail. */
export type DrillRef =
  | { kind: 'operation'; id: string }
  | { kind: 'session'; id: string }
  | { kind: 'product'; id: string }
  | { kind: 'offline'; id: string };

export interface DrillRow {
  ref: DrillRef;
  at: string | null;
  label: string;
  detail: string | null;
  amountXof: number | null;
  authorName: string | null;
  deviceName: string | null;
  /** Ligne qui n'est pas (encore) dans les totaux définitifs. */
  pending: boolean;
}

export interface DashboardView {
  period: {
    kind: DashboardPeriodKind;
    day: string;
    firstDay: string;
    lastDay: string;
    from: string;
    to: string;
    /** La période n'est pas terminée : les chiffres bougent encore. */
    ongoing: boolean;
  };
  generatedAt: string;
  /** Portée du droit « Tableau de bord » : toute l'officine, son équipe, ses propres opérations. */
  scope: 'all' | 'team' | 'own';
  netRevenue: {
    salesCount: number;
    salesXof: number;
    discountsXof: number;
    cancelsXof: number;
    returnsXof: number;
    netXof: number;
  };
  payments: { byMethod: Record<PaymentMethod, number>; repaymentsXof: number };
  cashBalance: {
    sessions: {
      id: string;
      drawerName: string;
      userName: string;
      status: 'open' | 'closed';
      expectedCashXof: number;
    }[];
    openExpectedXof: number;
  };
  cashGaps: { count: number; shortXof: number; overXof: number };
  operations: {
    sales: { count: number; totalXof: number };
    cancels: { count: number; totalXof: number };
    returns: { count: number; totalXof: number };
    discounts: { count: number; totalXof: number };
    cashMovements: number;
    paymentCorrections: number;
  };
  stockouts: { zero: number; belowMin: number };
  expiring: { soon: number; expired: number; warningDays: number };
  openIssues: {
    anomalies: { count: number; gapXof: number };
    offlinePending: number;
    validationsPending: number;
  };
  activity: {
    name: string;
    groupName: string | null;
    salesCount: number;
    salesXof: number;
    authors: string[];
  }[];
  /** Raisons pour lesquelles un indicateur n'est pas définitif (vide : définitif). */
  notDefinitive: Partial<Record<IndicatorKey, string[]>>;
}

/** Ce qui rend les chiffres d'argent provisoires (PRD §12, règles d'affichage). */
export function moneyCaveats(v: {
  ongoing: boolean;
  offlinePending: number;
  reversalRequests: number;
}): string[] {
  const out: string[] = [];
  if (v.ongoing) out.push('Période en cours');
  if (v.offlinePending) {
    out.push(`${v.offlinePending} vente(s) hors-ligne encaissée(s) non enregistrée(s)`);
  }
  if (v.reversalRequests) {
    out.push(`${v.reversalRequests} annulation(s) ou retour(s) en attente de validation`);
  }
  return out;
}
