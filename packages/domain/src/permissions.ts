import { z } from 'zod';

/**
 * Permissions par module et par action (PRD Epic B, ADR-0005).
 * Ces définitions sont partagées : l'API les applique, les écrans s'en servent pour
 * n'afficher que les actions permises (B-05) — masquer un bouton n'est jamais une protection.
 */
export const MODULES = [
  'users_groups',
  'roles_permissions',
  'sales',
  'offline_sales',
  'customers',
  'cash_session',
  'cash_movement',
  'handover',
  'cancellation',
  'payment_correction',
  'discount_price',
  'stock',
  'reception',
  'reports',
  'audit_log',
  'settings',
] as const;
export type PermissionModule = (typeof MODULES)[number];

export const MODULE_LABELS: Record<PermissionModule, string> = {
  users_groups: 'Utilisateurs et groupes',
  roles_permissions: 'Rôles et permissions',
  sales: 'Vente',
  offline_sales: 'Ventes hors-ligne à résoudre',
  customers: 'Clients et crédit',
  cash_session: 'Session de caisse',
  cash_movement: 'Entrées / sorties de caisse',
  handover: 'Passation',
  cancellation: 'Annulation / remboursement',
  payment_correction: 'Correction de moyen de paiement',
  discount_price: 'Remise, changement de prix',
  stock: 'Stock et régularisation',
  reception: 'Réception fournisseur',
  reports: 'Tableau de bord et rapports',
  audit_log: "Journal d'audit",
  settings: 'Paramètres officine',
};

/** C = consulter, Cr = créer, V = valider, A = annuler / demander, E = exporter, P = paramétrer. */
export const ACTIONS = ['view', 'create', 'validate', 'cancel', 'export', 'configure'] as const;
export type PermissionAction = (typeof ACTIONS)[number];

export const ACTION_LABELS: Record<PermissionAction, string> = {
  view: 'Consulter',
  create: 'Créer',
  validate: 'Valider',
  cancel: 'Annuler / demander',
  export: 'Exporter',
  configure: 'Paramétrer',
};

/** Portée : tout, son équipe (groupes dont on est responsable), ou ses propres éléments. */
export const SCOPES = ['all', 'team', 'own'] as const;
export type PermissionScope = (typeof SCOPES)[number];

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Heure attendue au format HH:MM');

/** Limites d'une permission (B-03) et seuil de double validation (B-04). */
export const permissionLimitsSchema = z
  .object({
    /** Montant maximal autorisé par opération, en XOF. */
    maxAmountXof: z.number().int().positive().optional(),
    /** Au-delà de ce montant, l'opération reste en attente d'un second validateur. */
    secondApprovalAboveXof: z.number().int().nonnegative().optional(),
    /** Postes autorisés (sinon : tous). */
    deviceIds: z.array(z.string().uuid()).min(1).optional(),
    /** Groupes dont il faut être membre actif au moment de l'action. */
    groupIds: z.array(z.string().uuid()).min(1).optional(),
    /** Plage horaire quotidienne, heure de Dakar ; « 22:00 → 06:00 » passe minuit. */
    hours: z.object({ from: hhmm, to: hhmm }).optional(),
    /** Période de validité. */
    validFrom: z.string().datetime({ offset: true }).optional(),
    validUntil: z.string().datetime({ offset: true }).optional(),
  })
  .strict()
  .refine((l) => !l.hours || l.hours.from !== l.hours.to, {
    message: 'Plage horaire vide',
    path: ['hours'],
  })
  .refine(
    (l) => !l.validFrom || !l.validUntil || Date.parse(l.validFrom) < Date.parse(l.validUntil),
    {
      message: 'Période de validité incohérente',
      path: ['validUntil'],
    },
  );
export type PermissionLimits = z.infer<typeof permissionLimitsSchema>;

export const permissionGrantSchema = z
  .object({
    module: z.enum(MODULES),
    action: z.enum(ACTIONS),
    scope: z.enum(SCOPES).default('all'),
    limits: permissionLimitsSchema.default({}),
  })
  .strict();
export type PermissionGrant = z.infer<typeof permissionGrantSchema>;
export type PermissionGrantInput = z.input<typeof permissionGrantSchema>;

/** Ensemble des permissions d'un rôle : au plus une entrée par couple module × action. */
export const permissionSetSchema = z
  .array(permissionGrantSchema)
  .max(MODULES.length * ACTIONS.length)
  .superRefine((grants, ctx) => {
    const seen = new Set<string>();
    grants.forEach((g, i) => {
      const key = `${g.module}:${g.action}`;
      if (seen.has(key)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${key} en double`, path: [i] });
      }
      seen.add(key);
    });
  });

export type DenialReason =
  | 'no_permission'
  | 'outside_period'
  | 'outside_hours'
  | 'device_not_allowed'
  | 'group_not_allowed'
  | 'amount_exceeded';

export type PermissionDecision =
  | { allowed: true; scope: PermissionScope; requiresSecondApproval: boolean }
  | { allowed: false; reason: DenialReason };

export interface PermissionContext {
  now: Date;
  deviceId: string;
  /** Groupes dont l'utilisateur est membre actif à `now`. */
  activeGroupIds: readonly string[];
  /** Montant de l'opération envisagée, si elle en a un. */
  amountXof?: number | null;
  /** Seuil de double validation de l'officine, quand la permission ne fixe pas le sien. */
  defaultSecondApprovalAboveXof?: number;
}

/** Minutes écoulées depuis minuit, heure de Dakar (UTC+0 sans heure d'été). */
export function dakarMinutes(date: Date): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Dakar',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return get('hour') * 60 + get('minute');
}

function toMinutes(value: string): number {
  const [h, m] = value.split(':').map(Number);
  return h! * 60 + m!;
}

function evaluateGrant(grant: PermissionGrant, ctx: PermissionContext): PermissionDecision {
  const l = grant.limits;
  const t = ctx.now.getTime();
  if (
    (l.validFrom && t < Date.parse(l.validFrom)) ||
    (l.validUntil && t >= Date.parse(l.validUntil))
  )
    return { allowed: false, reason: 'outside_period' };
  if (l.hours) {
    const now = dakarMinutes(ctx.now);
    const from = toMinutes(l.hours.from);
    const to = toMinutes(l.hours.to);
    const inside = from < to ? now >= from && now < to : now >= from || now < to;
    if (!inside) return { allowed: false, reason: 'outside_hours' };
  }
  if (l.deviceIds && !l.deviceIds.includes(ctx.deviceId))
    return { allowed: false, reason: 'device_not_allowed' };
  if (l.groupIds && !l.groupIds.some((g) => ctx.activeGroupIds.includes(g)))
    return { allowed: false, reason: 'group_not_allowed' };
  const amount = ctx.amountXof ?? null;
  if (amount !== null && l.maxAmountXof !== undefined && amount > l.maxAmountXof)
    return { allowed: false, reason: 'amount_exceeded' };
  const threshold = l.secondApprovalAboveXof ?? ctx.defaultSecondApprovalAboveXof;
  const requiresSecondApproval = amount !== null && threshold !== undefined && amount > threshold;
  return { allowed: true, scope: grant.scope, requiresSecondApproval };
}

const SCOPE_RANK: Record<PermissionScope, number> = { all: 3, team: 2, own: 1 };

/**
 * Décide si un ensemble de permissions (union des rôles actifs) autorise une action.
 * Si plusieurs rôles accordent la même action, la plus favorable l'emporte.
 * Le titulaire n'est pas évalué ici : il dispose de tous les droits.
 */
export function evaluatePermission(
  grants: readonly PermissionGrant[],
  module: PermissionModule,
  action: PermissionAction,
  ctx: PermissionContext,
): PermissionDecision {
  const matching = grants.filter((g) => g.module === module && g.action === action);
  if (matching.length === 0) return { allowed: false, reason: 'no_permission' };
  const decisions = matching.map((g) => evaluateGrant(g, ctx));
  const allowed = decisions.filter(
    (d): d is Extract<PermissionDecision, { allowed: true }> => d.allowed,
  );
  if (allowed.length === 0) return decisions[0]!;
  return allowed.reduce((best, d) => {
    if (best.requiresSecondApproval !== d.requiresSecondApproval)
      return d.requiresSecondApproval ? best : d;
    return SCOPE_RANK[d.scope] > SCOPE_RANK[best.scope] ? d : best;
  });
}

export interface RoleTemplate {
  key: string;
  name: string;
  description: string;
  grants: PermissionGrantInput[];
  /** Droits marqués « (d) » dans la matrice : accordés seulement sur délégation explicite. */
  delegable: { module: PermissionModule; action: PermissionAction }[];
}

const g = (
  module: PermissionModule,
  actions: PermissionAction[],
  scope: PermissionScope = 'all',
): PermissionGrantInput[] => actions.map((action) => ({ module, action, scope }));

/**
 * Rôles modèles issus de la matrice par défaut du PRD (§7). Le titulaire n'a pas de modèle :
 * il dispose de tous les droits. Chaque officine reçoit une copie modifiable de ces modèles.
 */
export const ROLE_TEMPLATES: readonly RoleTemplate[] = [
  {
    key: 'pharmacist',
    name: 'Pharmacien responsable',
    description:
      'Vente, validation des médicaments sur ordonnance, contrôle des sessions et du stock ; validations sur délégation.',
    grants: [
      ...g('sales', ['view', 'create', 'validate']),
      ...g('offline_sales', ['view']),
      ...g('customers', ['view', 'create', 'validate']),
      ...g('cash_session', ['view']),
      ...g('cash_session', ['create'], 'own'),
      ...g('cash_movement', ['view', 'create']),
      ...g('payment_correction', ['view', 'create']),
      ...g('handover', ['view', 'create']),
      ...g('stock', ['view']),
      ...g('reception', ['view']),
      ...g('reports', ['view']),
    ],
    delegable: [
      { module: 'users_groups', action: 'view' },
      { module: 'roles_permissions', action: 'view' },
      { module: 'offline_sales', action: 'validate' },
      { module: 'customers', action: 'configure' },
      { module: 'cash_session', action: 'validate' },
      { module: 'cash_movement', action: 'validate' },
      { module: 'handover', action: 'validate' },
      { module: 'cancellation', action: 'validate' },
      { module: 'payment_correction', action: 'validate' },
      { module: 'discount_price', action: 'validate' },
      { module: 'stock', action: 'validate' },
      { module: 'reception', action: 'validate' },
      { module: 'reports', action: 'export' },
      { module: 'audit_log', action: 'view' },
    ],
  },
  {
    key: 'shift_lead',
    name: 'Responsable de shift',
    description: 'Vente et passation ; consultation de son équipe et de son shift.',
    grants: [
      ...g('users_groups', ['view'], 'team'),
      ...g('sales', ['view', 'create']),
      ...g('customers', ['view', 'create']),
      ...g('cash_session', ['view']),
      ...g('cash_session', ['create'], 'own'),
      ...g('cash_movement', ['view', 'create']),
      ...g('payment_correction', ['view', 'create']),
      ...g('handover', ['create']),
      ...g('stock', ['view']),
      ...g('reports', ['view'], 'team'),
    ],
    delegable: [
      { module: 'customers', action: 'validate' },
      { module: 'cash_session', action: 'validate' },
      { module: 'cash_movement', action: 'validate' },
      { module: 'handover', action: 'validate' },
      { module: 'cancellation', action: 'validate' },
      { module: 'payment_correction', action: 'validate' },
      { module: 'discount_price', action: 'validate' },
    ],
  },
  {
    key: 'cashier',
    name: 'Caissier',
    description:
      'Vente, ses propres ventes et sa session de caisse, entrées / sorties de caisse, correction de moyen de paiement, passation ; demandes d’annulation et de remise.',
    grants: [
      ...g('sales', ['create']),
      ...g('sales', ['view'], 'own'),
      ...g('customers', ['view', 'create']),
      ...g('cash_session', ['create'], 'own'),
      ...g('handover', ['create']),
      ...g('cancellation', ['cancel']),
      ...g('discount_price', ['cancel']),
      ...g('cash_movement', ['create']),
      ...g('payment_correction', ['create']),
      ...g('stock', ['view']),
    ],
    delegable: [],
  },
  {
    key: 'seller',
    name: 'Vendeur / préparateur',
    description: 'Consultation du stock ; vente sur délégation.',
    grants: [...g('stock', ['view'])],
    delegable: [{ module: 'sales', action: 'view' }],
  },
  {
    key: 'receiver',
    name: 'Réceptionnaire',
    description: 'Réceptions fournisseurs et entrées de stock.',
    grants: [...g('stock', ['view', 'create']), ...g('reception', ['view', 'create'])],
    delegable: [],
  },
  {
    key: 'auditor',
    name: 'Auditeur',
    description: 'Consultation de tous les modules, export des rapports et du journal.',
    grants: [
      ...MODULES.flatMap((m) => g(m, ['view'])),
      ...g('reports', ['export']),
      ...g('audit_log', ['export']),
    ],
    delegable: [],
  },
];
