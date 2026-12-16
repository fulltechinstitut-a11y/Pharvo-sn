import { useContacts, whatsappHref } from './contacts';
import { WhatsAppIcon } from './Icons';

/**
 * Bouton WhatsApp flottant : ouvre la conversation avec l'équipe PHARVO, message pré-rempli.
 * Numéro et message viennent des coordonnées publiques (administration). Sans numéro ni lien
 * WhatsApp, ou si l'administration l'a désactivé, il n'est pas affiché.
 * La pulsation lente s'arrête si l'utilisateur a demandé de réduire les animations.
 */
export function WhatsAppButton() {
  const contacts = useContacts();
  const href = contacts.whatsappButton ? whatsappHref(contacts) : null;
  if (!href) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Besoin d’aide ? Contactez l’équipe PHARVO sur WhatsApp (nouvel onglet)"
      className="wa-button group fixed bottom-4 right-4 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-[#25D366] text-white shadow-lg shadow-brand-950/25 ring-1 ring-black/5 transition hover:scale-105 hover:bg-[#1ebe5b] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500 sm:bottom-6 sm:right-6"
    >
      <span aria-hidden="true" className="wa-pulse absolute inset-0 rounded-full bg-[#25D366]" />
      <WhatsAppIcon className="relative h-7 w-7" />
      <span
        role="tooltip"
        className="pointer-events-none absolute bottom-full right-0 mb-3 hidden whitespace-nowrap rounded-xl bg-brand-950 px-3 py-2 text-xs font-medium text-white shadow-lg group-hover:block group-focus-visible:block"
      >
        Besoin d’aide ? Contactez-nous sur WhatsApp
      </span>
    </a>
  );
}
