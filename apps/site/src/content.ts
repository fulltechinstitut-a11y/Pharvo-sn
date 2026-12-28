/**
 * Contenu du site vitrine. Tout est tiré du PRD et du cahier des charges :
 * aucun chiffre client ni témoignage inventé tant que le pilote n'a pas eu lieu.
 */

/** Contacts publics de l'équipe PHARVO (modifiables par variables de build Vercel). */
export const CONTACT_EMAIL: string =
  import.meta.env.VITE_CONTACT_EMAIL ?? 'fulltechinstitut@gmail.com';
export const CONTACT_PHONE: string = import.meta.env.VITE_CONTACT_PHONE ?? '+221 77 887 78 61';
/** Lien WhatsApp Business (sans message pré-rempli). */
export const WHATSAPP_URL: string =
  import.meta.env.VITE_WHATSAPP_URL ?? 'https://wa.me/message/6ANBZ2NHAKTXK1';
/** Numéro WhatsApp au format international sans « + » : permet un message pré-rempli. */
export const WHATSAPP_NUMBER: string = import.meta.env.VITE_WHATSAPP_NUMBER ?? '221778877861';
/** Horaires du support : affichés seulement une fois l'organisation réelle validée. */
export const SUPPORT_HOURS: string = import.meta.env.VITE_SUPPORT_HOURS ?? '';
/** Mention fiscale des prix (« HT », « TTC »…) : vide tant qu'elle n'est pas confirmée. */
export const PRICE_TAX_NOTE: string = import.meta.env.VITE_PRICE_TAX_NOTE ?? '';

/** Adresse du back-office (bouton « Se connecter »). */
export const BACKOFFICE_URL: string =
  import.meta.env.VITE_BACKOFFICE_URL ?? 'http://localhost:5174';

export const TAGLINE = 'La pharmacie maîtrisée. L’avenir connecté.';

/** Slogan commercial officiel. */
export const SLOGAN = 'Votre officine. Votre équipe. Votre contrôle.';

export const ROTATING_WORDS = ['Chaque chiffre', 'Chaque vente', 'Chaque écart', 'Chaque lot'];

/** Adresse de la page À propos (page à part entière, servie par le même site). */
export const ABOUT_PATH = '/a-propos';

/**
 * Navigation principale. Les ancres sont préfixées par « / » : depuis la page À propos, elles
 * ramènent à la section de l'accueil ; depuis l'accueil, elles défilent sans recharger.
 */
export const NAV = [
  { href: '/#modules', label: 'Fonctionnalités' },
  { href: '/#tarifs', label: 'Tarifs' },
  { href: '/#pionnieres', label: 'Officines pionnières' },
  { href: '/#support', label: 'Support' },
  { href: '/#securite', label: 'Sécurité' },
  { href: '/#faq', label: 'FAQ' },
  { href: ABOUT_PATH, label: 'À propos' },
];

/**
 * Liens de l'équipe de développement, repris tels quels du document « lien RSN » fourni par
 * la porteuse du projet (hyperliens du document, aucune adresse modifiée ni ajoutée).
 */
export const DEV_TEAM = {
  name: 'Full Tech Institut',
  links: [
    {
      kind: 'facebook',
      label: 'Facebook',
      href: 'https://www.facebook.com/share/1FCgSXmqEj/?mibextid=wwXIfr',
    },
    {
      kind: 'instagram',
      label: 'Instagram',
      href: 'https://www.instagram.com/full_tech_institut?knvt=MTh3eWIxczB3ZzQw&utm_source=qr',
    },
    {
      kind: 'linkedin',
      label: 'LinkedIn',
      href: 'https://www.linkedin.com/company/full-tech-institut/',
    },
    { kind: 'youtube', label: 'YouTube', href: 'https://www.youtube.com/@lajoker_impact' },
  ],
} as const;

export interface Module {
  id: string;
  tab: string;
  title: string;
  /** État réel : disponible aujourd'hui ou en développement. */
  status: 'ok' | 'soon';
  points: string[];
  highlight: { value: string; label: string };
}

export const MODULES: Module[] = [
  {
    id: 'caisse',
    status: 'ok',
    tab: 'Encaisser',
    title: 'Une caisse ouverte H24, des responsabilités claires',
    points: [
      'Sessions de caisse nominatives : chaque encaissement a un responsable',
      'Passation entre équipes : le sortant compte, l’entrant recompte et confirme',
      'Connexion du caissier par PIN, verrouillage automatique du poste',
    ],
    highlight: { value: 'H24', label: 'sans fermer la caisse aux changements d’équipe' },
  },
  {
    id: 'paiements',
    status: 'soon',
    tab: 'Rapprocher',
    title: 'Tous les moyens de paiement, rapprochés séparément',
    points: [
      'Espèces, Wave, Orange Money, carte, crédit client et tiers payant',
      'Paiement d’une vente en plusieurs moyens',
      'Écarts isolés par moyen de paiement, par session et par caissier',
    ],
    highlight: { value: '6', label: 'moyens de paiement suivis séparément' },
  },
  {
    id: 'stock',
    status: 'ok',
    tab: 'Stocker',
    title: 'Un stock que l’on peut expliquer, lot par lot',
    points: [
      'Numéro de lot, date de péremption, fournisseur et prix d’achat',
      'Lot périmé refusé à la réception et signalé en alerte',
      'Réceptions fournisseurs, retours et régularisations motivées',
    ],
    highlight: { value: '0', label: 'modification de stock sans mouvement tracé' },
  },
  {
    id: 'equipes',
    status: 'ok',
    tab: 'Organiser',
    title: 'Des équipes et des droits taillés pour votre officine',
    points: [
      'Groupes libres : matin, soir, nuit, week-end…',
      'Rôles prêts à l’emploi (pharmacien, chef d’équipe, caissier…) et modifiables',
      'Limites par poste, horaire, période et montant',
    ],
    highlight: { value: '12', label: 'modules × 6 actions, réglables finement' },
  },
  {
    id: 'pilotage',
    status: 'ok',
    tab: 'Piloter',
    title: 'Des indicateurs qui s’expliquent en un clic',
    points: [
      'Ventes, annulations, remises et remboursements par équipe et par période',
      'Chaque total se déplie jusqu’aux opérations qui le composent',
      'Anomalies ouvertes, ruptures et péremptions proches',
    ],
    highlight: { value: '100 %', label: 'des montants rattachés à leurs opérations' },
  },
  {
    id: 'hors-ligne',
    status: 'soon',
    tab: 'Continuer',
    title: 'Coupure Internet ou électrique : la vente continue',
    points: [
      'Le poste de caisse fonctionne hors ligne',
      'Synchronisation sans perte ni doublon au retour du réseau',
      'Toute incertitude de synchronisation est signalée, jamais cachée',
    ],
    highlight: { value: '0', label: 'vente perdue ou comptée deux fois' },
  },
];

export const STATS = [
  { value: '0', label: 'Modification de stock sans mouvement tracé, lot par lot' },
  { value: '12 × 6', label: 'Modules × actions pour régler finement les droits de chaque rôle' },
  { value: '100 %', label: 'Des opérations inscrites dans un journal infalsifiable' },
  { value: 'XOF', label: 'Pensé pour les officines du Sénégal, en franc CFA' },
];

export const PILLARS = [
  {
    eyebrow: 'Responsabilité',
    title: 'Fini les écarts de caisse sans responsable',
    text: 'Lors d’une relève, la personne sortante compte les espèces et rapproche Wave, Orange Money et carte, l’entrante recompte et confirme, éventuellement avec réserve. Chaque écart est daté, attribué, justifié par son responsable et clôturé par une personne habilitée. Vous saurez qui a encaissé quoi, et quand.',
    cta: 'Voir les forfaits',
    href: '#tarifs',
  },
  {
    eyebrow: 'Preuve',
    title: 'Chaque chiffre a une origine',
    text: 'Aucun solde n’est modifié directement : tout passe par une opération enregistrée, avec son auteur, son poste et son motif. Les corrections se font par contre-opération, jamais par effacement.',
    cta: 'Comprendre la sécurité',
    href: '#securite',
  },
];

export const SECURITY = [
  {
    title: 'Journal infalsifiable',
    text: 'Chaque opération est chaînée à la précédente par une empreinte cryptographique : une modification après coup se détecte.',
  },
  {
    title: 'Comptes individuels',
    text: 'Fini les comptes partagés. Chaque personne a son identifiant, son mot de passe ou son PIN de caisse, et ses droits.',
  },
  {
    title: 'Connexion protégée',
    text: 'Cinq mots de passe erronés bloquent le compte quinze minutes, et chaque connexion est inscrite au journal des accès.',
  },
  {
    title: 'Postes enregistrés',
    text: 'Seuls les postes autorisés par le titulaire peuvent ouvrir une session. Un poste perdu se révoque en un clic.',
  },
  {
    title: 'Données cloisonnées',
    text: 'Les données de chaque officine sont isolées au niveau de la base : une officine ne voit jamais celles d’une autre.',
  },
  {
    title: 'Historique des accès',
    text: 'Connexions, tentatives refusées, changements de droits : tout est consultable par le titulaire.',
  },
];

/** Questions fréquentes : réponses conformes à ce qui existe réellement aujourd'hui. */
export const FAQ = [
  {
    q: 'Quel forfait choisir pour ma pharmacie ?',
    a: 'COMPTOIR convient à une petite officine avec 1 ou 2 postes. DISPENSATION, notre recommandation, convient dès que plusieurs collaborateurs se relaient. GARDE s’adresse aux officines à forte activité avec plusieurs comptoirs. RÉSEAU concerne plusieurs pharmacies. En cas de doute, contactez-nous : nous vous conseillons gratuitement.',
  },
  {
    q: 'Quelle est la différence entre COMPTOIR, DISPENSATION et GARDE ?',
    a: 'Le nombre de postes simultanés (2, 4 ou 10) et la profondeur de l’organisation : DISPENSATION ajoute les équipes, les rôles personnalisés, la passation et les rapports ; GARDE ajoute le suivi renforcé de la caisse et les tableaux de bord avancés. Le tableau de comparaison indique ce qui est déjà disponible et ce qui est en développement.',
  },
  {
    q: 'Puis-je créer plusieurs utilisateurs ?',
    a: 'Oui. Chaque employé a son propre compte, avec ses droits. Les comptes partagés sont exclus : chaque opération doit être rattachée à la personne qui l’a faite.',
  },
  {
    q: 'PHARVO facture-t-il chaque employé ?',
    a: 'Non. Les utilisateurs et les équipes ne sont pas facturés individuellement, dans la limite d’un usage raisonnable. Le prix dépend du nombre de postes simultanés.',
  },
  {
    q: 'Que signifie un poste simultané ?',
    a: 'Un poste est un appareil de travail (ordinateur, tablette…). Un poste simultané est une session de travail ouverte au même moment. Avec 4 postes, quatre appareils peuvent travailler en même temps, quel que soit le nombre d’employés. Un poste supplémentaire coûte 5 000 F par mois ou 50 000 F par an.',
  },
  {
    q: 'Puis-je utiliser PHARVO sur plusieurs ordinateurs ?',
    a: 'Oui. PHARVO est une application web : un navigateur suffit, sur ordinateur, tablette ou téléphone. Chaque appareil est autorisé une fois par le titulaire, puis apparaît dans la liste des postes, où il peut être retiré à tout moment.',
  },
  {
    q: 'Puis-je passer d’un abonnement mensuel à annuel ?',
    a: 'Oui, au renouvellement, selon les conditions du contrat. L’abonnement annuel équivaut à dix mensualités : deux mois offerts. Le prix ne change jamais pendant une période déjà payée.',
  },
  {
    q: 'Les frais d’installation sont-ils obligatoires ?',
    a: 'La mise en service (50 000 F) couvre le paramétrage, la création des comptes, la configuration des équipes et la formation initiale, réalisés avec vous par l’équipe PHARVO. Elle est offerte aux 30 premières officines pionnières.',
  },
  {
    q: 'Comment contacter l’assistance ?',
    a: 'Par WhatsApp, par téléphone, et par assistance à distance avec votre autorisation. Les coordonnées figurent dans la section Support.',
  },
  {
    q: 'Comment mes données sont-elles protégées ?',
    a: 'Les données de chaque officine sont isolées au niveau de la base de données. Les accès sont nominatifs, un compte se bloque après cinq mots de passe erronés, seuls les appareils autorisés peuvent se connecter, et chaque opération est inscrite dans un journal infalsifiable.',
  },
  {
    q: 'Puis-je récupérer mes données si je quitte PHARVO ?',
    a: 'Oui : vos données vous appartiennent et restent exportables selon les conditions du contrat. Les exports complets sont en cours de développement.',
  },
  {
    q: 'PHARVO convient-il aux pharmacies avec plusieurs équipes ?',
    a: 'Oui, c’est sa raison d’être. Les équipes du matin, du soir et de la nuit, les groupes et les droits par rôle sont déjà disponibles. La passation de caisse entre équipes est disponible : la caisse ne ferme pas, l’entrant recompte et confirme.',
  },
  {
    q: 'PHARVO peut-il accompagner plusieurs officines ?',
    a: 'Oui, avec le forfait RÉSEAU, sur devis. Chaque officine dispose déjà de son espace séparé ; le pilotage centralisé de plusieurs pharmacies est en préparation.',
  },
  {
    q: 'Comment devenir une pharmacie pionnière ?',
    a: 'Remplissez le formulaire de la section Officines pionnières. Nous vous recontactons pour un premier échange. Le programme est limité aux 30 premières pharmacies partenaires.',
  },
  {
    q: 'Où en est PHARVO aujourd’hui ?',
    a: 'Les comptes, les équipes, les droits, le stock par lots, les réceptions fournisseurs et la vente au comptoir (espèces, Wave, Orange Money, carte, ticket), les sessions de caisse (fonds initial, espèces attendues, écart à la fermeture), le crédit client (plafonds, remboursements, retards), la passation de caisse entre équipes, les shifts et heures de relais, le suivi des écarts de caisse, le rapport de journée par shift, ainsi que l’annulation et le remboursement de ticket, les remises, les changements de prix, les entrées et sorties de caisse, la correction du moyen de paiement et les régularisations de stock avec double validation, le tableau de bord, les rapports par équipe, personne et poste et leurs exports sont opérationnels, comme la vente simple sans Internet. Les ventes faites pendant une coupure qui ne passent plus sont tranchées au back-office par une personne habilitée. Le tiers payant et le pilotage de plusieurs officines sont en développement, avec un pilote à Saint-Louis.',
  },
];
