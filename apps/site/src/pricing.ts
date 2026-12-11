/**
 * Offre commerciale PHARVO : forfaits, options et services. Source unique des prix affichés.
 * Chaque fonctionnalité porte son état réel : « ok » = disponible aujourd'hui dans PHARVO,
 * « soon » = en développement (jamais présentée comme opérationnelle).
 */

export type FeatureStatus = 'ok' | 'soon';
export interface Feature {
  label: string;
  status: FeatureStatus;
}

export type Billing = 'monthly' | 'annual';

export interface Plan {
  id: 'comptoir' | 'dispensation' | 'garde' | 'reseau';
  name: string;
  tagline: string;
  audience: string;
  /** Prix en francs CFA ; null = sur devis. */
  monthlyXof: number | null;
  annualXof: number | null;
  /** Postes simultanés inclus ; null = selon le devis. */
  seats: number | null;
  recommended?: boolean;
  includesPrevious?: string;
  features: Feature[];
  cta: string;
}

const ok = (label: string): Feature => ({ label, status: 'ok' });
const soon = (label: string): Feature => ({ label, status: 'soon' });

export const PLANS: Plan[] = [
  {
    id: 'comptoir',
    name: 'COMPTOIR',
    tagline: 'L’essentiel pour bien gérer.',
    audience: 'Petites pharmacies et officines indépendantes',
    monthlyXof: 12_500,
    annualXof: 125_000,
    seats: 2,
    features: [
      ok('Utilisateurs et équipes sans facturation individuelle'),
      ok('Comptes individuels et droits d’accès'),
      ok('Stock, lots et dates de péremption'),
      ok('Fournisseurs, réceptions et retours'),
      ok('Historique et traçabilité des opérations'),
      ok('Ventes et encaissements'),
      ok('Clôtures de caisse'),
      soon('Tableau de bord essentiel'),
      ok('Support WhatsApp et téléphone'),
    ],
    cta: 'Choisir COMPTOIR',
  },
  {
    id: 'dispensation',
    name: 'DISPENSATION',
    tagline: 'La maîtrise de votre équipe et de vos opérations.',
    audience: 'Pharmacies avec plusieurs collaborateurs et des rotations d’équipes',
    monthlyXof: 24_900,
    annualXof: 249_000,
    seats: 4,
    recommended: true,
    includesPrevious: 'Tout COMPTOIR, plus :',
    features: [
      ok('Équipes du matin, du soir et de la nuit'),
      ok('Groupes de travail avec plusieurs membres'),
      ok('Rôles et permissions personnalisés'),
      ok('Passation de consignes et de caisse'),
      ok('Écarts de caisse attribués et justifiés'),
      ok('Horaires de relais, rappel de relève et rapport par shift'),
      soon('Rapports par période et par utilisateur'),
      soon('Exports et états de gestion'),
      ok('Support prioritaire et assistance à distance'),
    ],
    cta: 'Choisir DISPENSATION',
  },
  {
    id: 'garde',
    name: 'GARDE',
    tagline: 'Une gestion renforcée pour les officines à forte activité.',
    audience: 'Plusieurs comptoirs, équipes nombreuses, activité continue',
    monthlyXof: 39_900,
    annualXof: 399_000,
    seats: 10,
    includesPrevious: 'Tout DISPENSATION, plus :',
    features: [
      ok('Sessions de caisse successives sans remise à zéro'),
      ok('Passations avec montants attendus et comptés'),
      ok('Rapprochement Wave, Orange Money et carte en fin de session'),
      ok('Suivi des écarts de caisse jusqu’à leur clôture'),
      soon('Contrôle des opérations sensibles'),
      soon('Tableaux de bord avancés'),
      soon('Performances par équipe et par poste'),
      ok('Accompagnement prioritaire et assistance à distance'),
    ],
    cta: 'Choisir GARDE',
  },
  {
    id: 'reseau',
    name: 'RÉSEAU',
    tagline: 'Le pilotage centralisé de plusieurs pharmacies.',
    audience: 'Groupements, chaînes et propriétaires de plusieurs officines',
    monthlyXof: null,
    annualXof: null,
    seats: null,
    includesPrevious: 'Tout GARDE, plus :',
    features: [
      ok('Données strictement séparées pour chaque officine'),
      soon('Espace central pour plusieurs pharmacies'),
      soon('Gestion centralisée des utilisateurs et des droits'),
      soon('Reporting consolidé et comparaison des officines'),
      ok('Accompagnement dédié et conditions négociées'),
    ],
    cta: 'Demander un devis',
  },
];

/** Options et services complémentaires (prix en francs CFA ; null = sur devis). */
export const EXTRA_SEAT = { monthlyXof: 5_000, annualXof: 50_000 };

export const SERVICES: { label: string; price: string }[] = [
  { label: 'Installation et paramétrage initial', price: '50 000 F' },
  { label: 'Formation supplémentaire sur site', price: '35 000 F / jour' },
  { label: 'Migration complexe de données', price: 'Sur devis' },
  { label: 'Configuration d’une nouvelle officine', price: 'À partir de 50 000 F' },
  { label: 'Intégration spécifique ou développement sur mesure', price: 'Sur devis' },
];

export const SETUP_INCLUDES = [
  'Configuration initiale et paramétrage de l’officine',
  'Création du compte administrateur',
  'Configuration des équipes',
  'Formation initiale',
  'Accompagnement au démarrage',
];

/** « 12 500 F » : espace insécable comme séparateur de milliers. */
export function formatXof(amount: number): string {
  return `${String(amount).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} F`;
}

/** Économie de l'abonnement annuel par rapport à douze mensualités. */
export function annualSaving(plan: Pick<Plan, 'monthlyXof' | 'annualXof'>): number | null {
  if (plan.monthlyXof === null || plan.annualXof === null) return null;
  return plan.monthlyXof * 12 - plan.annualXof;
}

/** Équivalent mensuel de l'abonnement annuel, arrondi au franc (indication seulement). */
export function annualMonthlyEquivalent(plan: Pick<Plan, 'annualXof'>): number | null {
  return plan.annualXof === null ? null : Math.round(plan.annualXof / 12);
}

/** Nombre de mois offerts par l'abonnement annuel. */
export function freeMonths(plan: Pick<Plan, 'monthlyXof' | 'annualXof'>): number | null {
  const s = annualSaving(plan);
  return s === null || plan.monthlyXof === null ? null : s / plan.monthlyXof;
}

/** Tableau de comparaison : une ligne par critère, une valeur par forfait (ordre de PLANS). */
export const COMPARISON: { label: string; values: (string | boolean)[]; soon?: boolean }[] = [
  { label: 'Postes simultanés inclus', values: ['2', '4', '10', 'Sur devis'] },
  { label: 'Utilisateurs', values: ['Illimités*', 'Illimités*', 'Illimités*', 'Illimités*'] },
  { label: 'Stock, lots et péremptions', values: [true, true, true, true] },
  { label: 'Fournisseurs, réceptions et retours', values: [true, true, true, true] },
  { label: 'Historique et traçabilité', values: [true, true, true, true] },
  { label: 'Équipes et groupes de travail', values: [false, true, true, true] },
  { label: 'Rôles et permissions personnalisés', values: [false, true, true, true] },
  { label: 'Ventes et encaissements', values: [true, true, true, true] },
  { label: 'Passation et écarts de caisse', values: [false, true, true, true] },
  { label: 'Rapports et exports', values: [false, true, true, true], soon: true },
  { label: 'Sessions de caisse successives', values: [false, false, true, true] },
  { label: 'Tableaux de bord avancés', values: [false, false, true, true], soon: true },
  { label: 'Plusieurs officines centralisées', values: [false, false, false, true], soon: true },
  {
    label: 'Support',
    values: [
      'WhatsApp, téléphone',
      'Prioritaire + à distance',
      'Prioritaire + à distance',
      'Dédié',
    ],
  },
];
