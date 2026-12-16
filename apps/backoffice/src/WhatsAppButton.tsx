import { publicContactsSchema, whatsappLink, type PublicContacts } from '@pharvo/domain';
import { useEffect, useState } from 'react';

/**
 * Bouton WhatsApp flottant des écrans publics (ajout d'appareil, connexion, inscription) :
 * l'utilisateur joint l'équipe PHARVO. Numéro et message viennent des coordonnées publiques
 * saisies dans l'administration ; sans numéro ni lien, ou bouton désactivé, rien n'est affiché.
 * Il n'apparaît jamais dans les écrans de travail, où il pourrait masquer une action.
 */
export function WhatsAppButton() {
  const [contacts, setContacts] = useState<PublicContacts | null>(null);
  useEffect(() => {
    let alive = true;
    fetch('/api/public/contacts')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: unknown) => {
        const parsed = publicContactsSchema.strip().safeParse(data);
        if (alive && parsed.success) setContacts(parsed.data);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const href = contacts?.whatsappButton ? whatsappLink(contacts) : null;
  if (!href) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Besoin d’aide ? Contactez l’équipe PHARVO sur WhatsApp (nouvel onglet)"
      className="group fixed bottom-4 right-4 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-[#25D366] text-white shadow-lg shadow-slate-900/20 ring-1 ring-black/5 transition hover:scale-105 hover:bg-[#1ebe5b] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#128C7E] sm:bottom-6 sm:right-6"
      style={{ marginBottom: 'env(safe-area-inset-bottom)' }}
    >
      <span
        aria-hidden="true"
        className="absolute inset-0 rounded-full bg-[#25D366] opacity-60 motion-safe:animate-[wa-pulse_2.8s_ease-out_infinite]"
      />
      <WhatsAppIcon />
      <span
        role="tooltip"
        className="pointer-events-none absolute bottom-full right-0 mb-3 hidden whitespace-nowrap rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white shadow-lg group-hover:block group-focus-visible:block"
      >
        Besoin d’aide ? Contactez-nous sur WhatsApp
      </span>
    </a>
  );
}

export function WhatsAppIcon({ className = 'relative h-7 w-7' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={className} fill="currentColor">
      <path d="M16.04 3C9 3 3.3 8.66 3.3 15.65c0 2.24.6 4.43 1.73 6.36L3.2 29l7.2-1.88a12.8 12.8 0 0 0 5.63 1.31h.01c7.03 0 12.74-5.67 12.74-12.65C28.78 8.66 23.07 3 16.04 3Zm0 23.27h-.01a10.6 10.6 0 0 1-5.4-1.47l-.39-.23-4.27 1.12 1.14-4.15-.25-.42a10.43 10.43 0 0 1-1.62-5.6c0-5.8 4.75-10.52 10.6-10.52 2.83 0 5.49 1.1 7.49 3.09a10.4 10.4 0 0 1 3.1 7.44c0 5.8-4.76 10.53-10.6 10.53Zm5.81-7.88c-.32-.16-1.88-.92-2.17-1.03-.29-.1-.5-.16-.71.16-.21.31-.82 1.03-1 1.24-.19.21-.37.24-.69.08-.32-.16-1.34-.49-2.55-1.56a9.53 9.53 0 0 1-1.77-2.18c-.18-.32-.02-.49.14-.65.14-.14.32-.37.48-.55.16-.18.21-.31.32-.52.1-.21.05-.4-.03-.55-.08-.16-.71-1.7-.98-2.33-.26-.61-.52-.53-.71-.54h-.61c-.21 0-.55.08-.84.4-.29.31-1.1 1.07-1.1 2.62 0 1.54 1.13 3.03 1.29 3.24.16.21 2.22 3.37 5.38 4.72.75.32 1.34.52 1.8.66.76.24 1.44.2 1.99.12.6-.09 1.88-.76 2.14-1.5.27-.74.27-1.37.19-1.5-.08-.13-.29-.21-.61-.37Z" />
    </svg>
  );
}
