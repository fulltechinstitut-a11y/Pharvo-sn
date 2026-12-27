import { useEffect, useState } from 'react';
import { CONTACT_EMAIL, CONTACT_PHONE, WHATSAPP_NUMBER, WHATSAPP_URL } from './content';

/**
 * Coordonnées publiques de l'équipe PHARVO. Elles sont saisies dans l'espace d'administration
 * et lues ici au chargement (/api/public/contacts) ; tant que la réponse n'est pas arrivée, ou
 * si l'API est injoignable, le site affiche les coordonnées validées de la configuration.
 * Un champ vide n'est jamais affiché : aucune coordonnée n'est inventée.
 */
export interface SiteContacts {
  phone: string | null;
  whatsappNumber: string | null;
  whatsappUrl: string | null;
  whatsappMessage: string | null;
  whatsappButton: boolean;
  email: string | null;
  address: string | null;
  website: string | null;
  facebook: string | null;
  instagram: string | null;
  linkedin: string | null;
  youtube: string | null;
  tiktok: string | null;
}

export const DEFAULT_WHATSAPP_MESSAGE =
  'Bonjour l’équipe PHARVO, je souhaite obtenir des informations sur votre logiciel de gestion d’officine.';

export const FALLBACK_CONTACTS: SiteContacts = {
  phone: CONTACT_PHONE || null,
  whatsappNumber: WHATSAPP_NUMBER || null,
  whatsappUrl: WHATSAPP_URL || null,
  whatsappMessage: DEFAULT_WHATSAPP_MESSAGE,
  whatsappButton: true,
  email: CONTACT_EMAIL || null,
  address: 'Saint-Louis, Sénégal',
  website: null,
  facebook: null,
  instagram: null,
  linkedin: null,
  youtube: null,
  tiktok: null,
};

/** N'accepte que des liens https (jamais javascript:, data:…). */
export function safeUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    return new URL(value).protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

const str = (v: unknown, max = 300): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;

export function parseContacts(data: unknown): SiteContacts | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (!('whatsappButton' in d)) return null;
  const number = str(d.whatsappNumber, 15);
  return {
    phone: str(d.phone, 30),
    whatsappNumber: number && /^\d{8,15}$/.test(number) ? number : null,
    whatsappUrl: safeUrl(d.whatsappUrl),
    whatsappMessage: str(d.whatsappMessage),
    whatsappButton: d.whatsappButton !== false,
    email: str(d.email, 120),
    address: str(d.address, 200),
    website: safeUrl(d.website),
    facebook: safeUrl(d.facebook),
    instagram: safeUrl(d.instagram),
    linkedin: safeUrl(d.linkedin),
    youtube: safeUrl(d.youtube),
    tiktok: safeUrl(d.tiktok),
  };
}

/** Lien de conversation WhatsApp : message pré-rempli avec un numéro, sinon lien Business. */
export function whatsappHref(c: SiteContacts, message?: string): string | null {
  const text = message ?? c.whatsappMessage;
  if (c.whatsappNumber) {
    return `https://wa.me/${c.whatsappNumber}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
  }
  return c.whatsappUrl;
}

export const telHref = (phone: string) => `tel:${phone.replace(/[^\d+]/g, '')}`;

let current: SiteContacts = FALLBACK_CONTACTS;
let loading: Promise<void> | null = null;
const listeners = new Set<(c: SiteContacts) => void>();

function load(): Promise<void> {
  loading ??= fetch('/api/public/contacts')
    .then((r) => (r.ok ? r.json() : null))
    .then((data: unknown) => {
      const parsed = parseContacts(data);
      if (parsed) {
        current = parsed;
        listeners.forEach((l) => l(current));
      }
    })
    .catch(() => undefined);
  return loading;
}

export function useContacts(): SiteContacts {
  const [contacts, setContacts] = useState(current);
  useEffect(() => {
    listeners.add(setContacts);
    if (typeof fetch === 'function') void load();
    return () => {
      listeners.delete(setContacts);
    };
  }, []);
  return contacts;
}
