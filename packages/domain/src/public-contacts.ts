import { z } from 'zod';

/**
 * Coordonnées publiques de l'équipe PHARVO (site vitrine, page À propos, bouton WhatsApp).
 * Modifiables par l'équipe PHARVO dans l'espace d'administration ; tant qu'elles n'y ont pas
 * été enregistrées, les valeurs par défaut ci-dessous s'appliquent. Elles reprennent
 * uniquement les coordonnées validées par la porteuse du projet (2026-12-09) : rien n'est
 * inventé, un champ vide n'est simplement pas affiché.
 */

function text(max: number) {
  return z
    .string()
    .max(max)
    .nullable()
    .default(null)
    .transform((s) => {
      const v = (s ?? '').replace(/\s+/g, ' ').trim();
      return v ? v : null;
    });
}

/** Adresse web en https uniquement (jamais de javascript:, data:…). */
const httpsUrl = z
  .string()
  .trim()
  .max(300)
  .nullable()
  .default(null)
  .transform((s) => (s ? s : null))
  .refine((s) => {
    if (s === null) return true;
    try {
      return new URL(s).protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Adresse attendue au format https://…');

export const publicContactsSchema = z
  .object({
    phone: text(30),
    /** Numéro WhatsApp au format international, chiffres seuls (ex. 221771234567). */
    whatsappNumber: z
      .string()
      .trim()
      .nullable()
      .default(null)
      .transform((s) => (s ? s.replace(/[\s+().-]/g, '') : null))
      .refine((s) => s === null || /^\d{8,15}$/.test(s), 'Numéro WhatsApp : 8 à 15 chiffres'),
    /** Lien WhatsApp Business (wa.me/message/…) utilisé si aucun numéro n'est renseigné. */
    whatsappUrl: httpsUrl,
    /** Message pré-rempli à l'ouverture de la conversation (avec un numéro seulement). */
    whatsappMessage: text(300),
    /** Bouton WhatsApp flottant affiché sur le site et les écrans publics. */
    whatsappButton: z.boolean().default(true),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(120)
      .nullable()
      .default(null)
      .transform((s) => (s ? s : null))
      .refine((s) => s === null || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s), 'Adresse e-mail invalide'),
    address: text(200),
    website: httpsUrl,
    facebook: httpsUrl,
    instagram: httpsUrl,
    linkedin: httpsUrl,
    youtube: httpsUrl,
    tiktok: httpsUrl,
  })
  .strict();
export type PublicContacts = z.infer<typeof publicContactsSchema>;

/** Coordonnées validées le 2026-12-09, en vigueur tant que l'administration n'en a pas saisi. */
export const DEFAULT_PUBLIC_CONTACTS: PublicContacts = {
  phone: '+221 77 887 78 61',
  whatsappNumber: '221778877861',
  whatsappUrl: 'https://wa.me/message/6ANBZ2NHAKTXK1',
  whatsappMessage:
    'Bonjour l’équipe PHARVO, je souhaite obtenir des informations sur votre logiciel de gestion d’officine.',
  whatsappButton: true,
  email: 'fulltechinstitut@gmail.com',
  address: 'Saint-Louis, Sénégal',
  website: null,
  facebook: null,
  instagram: null,
  linkedin: null,
  youtube: null,
  tiktok: null,
};

export interface PublicContactsView extends PublicContacts {
  /** Faux tant que l'équipe PHARVO n'a rien enregistré : ce sont les valeurs par défaut. */
  configured: boolean;
  updatedAt: string | null;
}

/**
 * Lien d'ouverture de la conversation WhatsApp : avec le numéro, le message est pré-rempli ;
 * sinon le lien WhatsApp Business ; `null` si rien n'est renseigné (bouton non affiché).
 */
export function whatsappLink(
  c: Pick<PublicContacts, 'whatsappNumber' | 'whatsappUrl' | 'whatsappMessage'>,
  message?: string,
): string | null {
  const text = message ?? c.whatsappMessage;
  if (c.whatsappNumber) {
    return `https://wa.me/${c.whatsappNumber}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
  }
  return c.whatsappUrl ?? null;
}
