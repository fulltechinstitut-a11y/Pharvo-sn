import type { PermissionAction, PermissionModule } from '@pharvo/domain';

export type ScreenId = 'users' | 'groups' | 'roles' | 'devices' | 'history';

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
  { label: 'Tableau de bord', sprint: 'S11' },
  { label: 'Investigation', sprint: 'S11' },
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
  { label: 'Caisses et sessions', sprint: 'S7' },
  { label: 'Validations en attente', sprint: 'S9' },
  { label: 'Catalogue, lots, stock', sprint: 'S4' },
  { label: 'Réceptions et fournisseurs', sprint: 'S5' },
  { label: 'Inventaire', sprint: 'S12' },
  {
    label: 'Historique et accès',
    sprint: 'S3',
    screen: 'history',
    requires: [
      { module: 'roles_permissions', action: 'view' },
      { module: 'audit_log', action: 'view' },
    ],
  },
  {
    label: 'Postes',
    sprint: 'S2',
    screen: 'devices',
    requires: [{ module: 'settings', action: 'view' }],
  },
];
