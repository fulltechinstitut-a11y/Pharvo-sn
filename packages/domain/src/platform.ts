import { z } from 'zod';

/**
 * Inscription des officines et abonnements (ADR-0010).
 * Une officine s'inscrit en ligne ; l'équipe PHARVO vérifie puis valide la demande, ce qui crée
 * l'officine et démarre l'essai gratuit. À la fin de l'essai, sans abonnement actif, l'accès
 * est bloqué.
 */

export const PLAN_KEYS = ['comptoir', 'dispensation', 'garde', 'reseau'] as const;
export type PlanKey = (typeof PLAN_KEYS)[number];

export const PLAN_LABELS: Record<PlanKey, string> = {
  comptoir: 'PHARVO COMPTOIR',
  dispensation: 'PHARVO DISPENSATION',
  garde: 'PHARVO GARDE',
  reseau: 'PHARVO RÉSEAU',
};

/** Postes simultanés inclus (RÉSEAU : sur devis). */
export const PLAN_SEATS: Record<PlanKey, number | null> = {
  comptoir: 2,
  dispensation: 4,
  garde: 10,
  reseau: null,
};

export const TRIAL_DAYS = 15;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .default(null)
    .transform((v) => (v ? v : null));

/**
 * Identifiant de caisse à partir du nom : « Awa Diop » → « awa.diop ». Toujours valide (3 à 40
 * caractères), même pour un nom très court ou écrit dans un autre alphabet.
 */
export function loginFromName(fullName: string): string {
  const base = fullName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 40)
    .replace(/\.+$/, '');
  return base.length >= 3 ? base : `titulaire${base ? `.${base}` : ''}`;
}

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('Adresse e-mail invalide')
  .max(120);

export const signupInputSchema = z
  .object({
    pharmacyName: z.string().trim().min(3).max(120),
    city: z.string().trim().min(2).max(80),
    address: z.string().trim().min(3, 'Adresse de l’officine à préciser').max(200),
    /** Numéro d'autorisation d'exploiter l'officine, vérifié par l'équipe PHARVO. */
    licenseNumber: z.string().trim().min(2, 'Numéro d’autorisation à préciser').max(60),
    ownerFullName: z.string().trim().min(3).max(120),
    email: emailSchema,
    phone: z
      .string()
      .trim()
      .regex(/^\+?[0-9 ]{9,20}$/, 'Numéro de téléphone invalide'),
    /** Forfait choisi sur le site, s'il y en a un ; confirmé avant la fin de l'essai. */
    plan: z.enum(PLAN_KEYS).default('dispensation'),
    message: optionalText(1000),
    /** Champ piège invisible : un robot le remplit, un humain non. */
    website: z.string().max(200).optional(),
  })
  .strict();
export type SignupInput = z.infer<typeof signupInputSchema>;

export const SIGNUP_STATUSES = [
  'pending',
  'in_review',
  'info_requested',
  'approved',
  'rejected',
] as const;
export type SignupStatus = (typeof SIGNUP_STATUSES)[number];

export const SIGNUP_STATUS_LABELS: Record<SignupStatus, string> = {
  pending: 'Nouvelle demande',
  in_review: 'En cours de vérification',
  info_requested: 'Informations complémentaires demandées',
  approved: 'Validée',
  rejected: 'Refusée',
};

/** Décisions possibles sur une demande, et statuts d'où elles partent. */
export const SIGNUP_ACTIONS = {
  review: { from: ['pending', 'info_requested'], to: 'in_review' },
  request_info: { from: ['pending', 'in_review'], to: 'info_requested' },
  approve: { from: ['pending', 'in_review', 'info_requested'], to: 'approved' },
  reject: { from: ['pending', 'in_review', 'info_requested'], to: 'rejected' },
} as const satisfies Record<string, { from: readonly SignupStatus[]; to: SignupStatus }>;
export type SignupAction = keyof typeof SIGNUP_ACTIONS;

export function signupActionAllowed(action: SignupAction, status: SignupStatus): boolean {
  return (SIGNUP_ACTIONS[action].from as readonly SignupStatus[]).includes(status);
}

const personName = (label: string) => z.string().trim().min(1, `${label} à préciser`).max(60);

/** Activation par le responsable : rien n'y désigne l'officine, sauf le lien reçu par e-mail. */
export const activationSchema = z
  .object({
    token: z.string().min(20).max(100),
    firstName: personName('Prénom'),
    lastName: personName('Nom'),
    password: z.string().min(1).max(200),
    deviceName: z.string().trim().min(2).max(60),
  })
  .strict();
export type ActivationInput = z.infer<typeof activationSchema>;

export const SUBSCRIPTION_STATUSES = ['trial', 'active', 'suspended'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export interface SubscriptionState {
  status: SubscriptionStatus;
  /** Fin d'essai (instant exclu). */
  trialEndsAt: string | null;
  /** Abonnement payé jusqu'à cette date incluse (AAAA-MM-JJ, heure de Dakar). */
  paidUntil: string | null;
}

export type AccessReason = 'trial' | 'paid' | 'trial_ended' | 'payment_due' | 'suspended';

/** L'officine peut-elle utiliser PHARVO à cet instant ? */
export function subscriptionAccess(
  s: SubscriptionState,
  now: Date,
): { allowed: boolean; reason: AccessReason } {
  if (s.status === 'suspended') return { allowed: false, reason: 'suspended' };
  if (s.status === 'trial') {
    const ok = s.trialEndsAt !== null && now.getTime() < Date.parse(s.trialEndsAt);
    return { allowed: ok, reason: ok ? 'trial' : 'trial_ended' };
  }
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Dakar' }).format(now);
  const ok = s.paidUntil !== null && today <= s.paidUntil;
  return { allowed: ok, reason: ok ? 'paid' : 'payment_due' };
}

export const ACCESS_LABELS: Record<AccessReason, string> = {
  trial: 'Essai en cours',
  paid: 'Abonnement actif',
  trial_ended: 'Essai terminé',
  payment_due: 'Abonnement à renouveler',
  suspended: 'Suspendu',
};

/** Actions de l'équipe PHARVO sur l'abonnement d'une officine. */
export const subscriptionActionSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('extend_trial'),
      days: z.number().int().min(1).max(60),
      reason: z.string().trim().min(3).max(500),
    })
    .strict(),
  z
    .object({
      action: z.literal('activate'),
      plan: z.enum(PLAN_KEYS),
      paidUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date attendue au format AAAA-MM-JJ'),
      /** Référence du paiement reçu (Wave, virement, espèces…). */
      paymentRef: z.string().trim().min(2).max(120),
      amountXof: z.number().int().min(0).max(100_000_000),
    })
    .strict(),
  z
    .object({
      action: z.literal('suspend'),
      reason: z.string().trim().min(3).max(500),
    })
    .strict(),
  z
    .object({
      action: z.literal('resume'),
      reason: z.string().trim().min(3).max(500),
    })
    .strict(),
]);
export type SubscriptionAction = z.infer<typeof subscriptionActionSchema>;
