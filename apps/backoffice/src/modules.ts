import type { PermissionAction, PermissionModule } from '@pharvo/domain';

export type ScreenId =
  | 'users'
  | 'groups'
  | 'roles'
  | 'devices'
  | 'history'
  | 'catalog'
  | 'stock'
  | 'aisles'
  | 'receptions'
  | 'cash'
  | 'register'
  | 'customers'
  | 'day'
  | 'validations'
  | 'offline'
  | 'dashboard'
  | 'investigation'
  | 'inventory';

export interface NavItem {
  label: string;
  sprint: string;
  /** Écran disponible ; sinon le module est annoncé avec son sprint de livraison. */
  screen?: ScreenId;
  /** Permission nécessaire pour voir l'entrée (B-05). */
  requires?: { module: PermissionModule; action: PermissionAction }[];
  ownerOnly?: boolean;
}

/** Modules du back-office (PRD §17) et sprint de livraison prévu. */
export const MODULES: NavItem[] = [
  {
    label: 'Tableau de bord',
    sprint: 'S11',
    screen: 'dashboard',
    requires: [{ module: 'reports', action: 'view' }],
  },
  {
    label: 'Investigation',
    sprint: 'S11',
    screen: 'investigation',
    requires: [{ module: 'reports', action: 'view' }],
  },
  {
    label: 'Utilisateurs',
    sprint: 'S2',
    screen: 'users',
    requires: [{ module: 'users_groups', action: 'view' }],
  },
  {
    label: 'Groupes et équipes',
    sprint: 'S3',
    screen: 'groups',
    requires: [{ module: 'users_groups', action: 'view' }],
  },
  {
    label: 'Rôles et permissions',
    sprint: 'S3',
    screen: 'roles',
    requires: [{ module: 'roles_permissions', action: 'view' }],
  },
  {
    label: 'Postes (appareils)',
    sprint: 'S2',
    screen: 'devices',
    requires: [{ module: 'settings', action: 'view' }],
  },
  {
    label: 'Caisses et sessions',
    sprint: 'S7',
    screen: 'cash',
    requires: [
      { module: 'cash_session', action: 'view' },
      { module: 'cash_session', action: 'create' },
      { module: 'cash_session', action: 'validate' },
      { module: 'cash_movement', action: 'view' },
      { module: 'cash_movement', action: 'validate' },
      { module: 'payment_correction', action: 'view' },
      { module: 'payment_correction', action: 'validate' },
      { module: 'settings', action: 'configure' },
    ],
  },
  {
    label: 'Registre des ventes',
    sprint: 'S13',
    screen: 'register',
    requires: [
      { module: 'cash_session', action: 'create' },
      { module: 'cash_session', action: 'view' },
      { module: 'cash_session', action: 'validate' },
    ],
  },
  {
    label: 'Journée de caisse',
    sprint: 'S8',
    screen: 'day',
    requires: [{ module: 'cash_session', action: 'view' }],
  },
  {
    label: 'Clients et crédit',
    sprint: 'S6b',
    screen: 'customers',
    requires: [
      { module: 'customers', action: 'view' },
      { module: 'settings', action: 'configure' },
    ],
  },
  {
    label: 'Validations en attente',
    sprint: 'S9',
    screen: 'validations',
    requires: [
      { module: 'cancellation', action: 'validate' },
      { module: 'cancellation', action: 'view' },
      { module: 'cancellation', action: 'cancel' },
      { module: 'discount_price', action: 'validate' },
      { module: 'discount_price', action: 'view' },
      { module: 'stock', action: 'validate' },
      { module: 'stock', action: 'create' },
      { module: 'settings', action: 'configure' },
    ],
  },
  {
    label: 'Ventes hors-ligne',
    sprint: 'S10',
    screen: 'offline',
    requires: [
      { module: 'offline_sales', action: 'view' },
      { module: 'offline_sales', action: 'validate' },
    ],
  },
  {
    label: 'Catalogue et lots',
    sprint: 'S4',
    screen: 'catalog',
    requires: [{ module: 'stock', action: 'view' }],
  },
  {
    label: 'Stock et alertes',
    sprint: 'S4',
    screen: 'stock',
    requires: [{ module: 'stock', action: 'view' }],
  },
  {
    label: 'Rayons',
    sprint: 'S13',
    screen: 'aisles',
    requires: [{ module: 'stock', action: 'view' }],
  },
  {
    label: 'Réceptions et fournisseurs',
    sprint: 'S5',
    screen: 'receptions',
    requires: [{ module: 'reception', action: 'view' }],
  },
  {
    label: 'Inventaire',
    sprint: 'S12',
    screen: 'inventory',
    requires: [
      { module: 'stock', action: 'create' },
      { module: 'stock', action: 'validate' },
    ],
  },
  {
    label: 'Historique et accès',
    sprint: 'S3',
    screen: 'history',
    requires: [
      { module: 'roles_permissions', action: 'view' },
      { module: 'audit_log', action: 'view' },
    ],
  },
];
