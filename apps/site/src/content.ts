/**
 * Contenu du site vitrine. Tout est tiré du PRD et du cahier des charges :
 * aucun chiffre client ni témoignage inventé tant que le pilote n'a pas eu lieu.
 */

/** Adresse de contact pour les demandes de démo. À renseigner avant la mise en ligne. */
export const CONTACT_EMAIL: string = import.meta.env.VITE_CONTACT_EMAIL ?? '';

/** Adresse du back-office (bouton « Se connecter »). */
export const BACKOFFICE_URL: string =
  import.meta.env.VITE_BACKOFFICE_URL ?? 'http://localhost:5174';

export const TAGLINE = 'La pharmacie maîtrisée. L’avenir connecté.';

export const ROTATING_WORDS = ['Chaque chiffre', 'Chaque vente', 'Chaque écart', 'Chaque lot'];

export const NAV = [
  { href: '#modules', label: 'Fonctionnalités' },
  { href: '#caisse', label: 'Caisse H24' },
  { href: '#securite', label: 'Sécurité' },
  { href: '#pilote', label: 'Pilote' },
  { href: '#faq', label: 'Questions' },
];

export interface Module {
  id: string;
  tab: string;
  title: string;
  points: string[];
  highlight: { value: string; label: string };
}

export const MODULES: Module[] = [
  {
    id: 'caisse',
    tab: 'Encaisser',
    title: 'Une caisse ouverte H24, des responsabilités claires',
    points: [
      'Sessions de caisse nominatives : chaque encaissement a un responsable',
      'Passation entre équipes avec comptage et confirmation de l’entrant',
      'Connexion du caissier par PIN, verrouillage automatique du poste',
    ],
    highlight: { value: 'H24', label: 'sans fermer la caisse aux changements d’équipe' },
  },
  {
    id: 'paiements',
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
    tab: 'Stocker',
    title: 'Un stock que l’on peut expliquer, lot par lot',
    points: [
      'Numéro de lot, date de péremption, fournisseur et prix d’achat',
      'Blocage à la vente des lots périmés',
      'Réception fournisseur, inventaires et régularisations motivées',
    ],
    highlight: { value: '0', label: 'modification de stock sans mouvement tracé' },
  },
  {
    id: 'equipes',
    tab: 'Organiser',
    title: 'Des équipes et des droits taillés pour votre officine',
    points: [
      'Groupes libres : matin, soir, nuit, week-end…',
      'Rôles prêts à l’emploi (pharmacien, chef d’équipe, caissier…) et modifiables',
      'Limites par poste, horaire, période et montant, avec double validation',
    ],
    highlight: { value: '12', label: 'modules × 6 actions, réglables finement' },
  },
  {
    id: 'pilotage',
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
  { value: 'H24', label: 'Caisse disponible jour et nuit, équipe après équipe' },
  { value: '6', label: 'Moyens de paiement rapprochés, dont Wave et Orange Money' },
  { value: '100 %', label: 'Des opérations inscrites dans un journal infalsifiable' },
  { value: 'XOF', label: 'Pensé pour les officines du Sénégal, en franc CFA' },
];

export const PILLARS = [
  {
    eyebrow: 'Responsabilité',
    title: 'Fini les écarts de caisse sans responsable',
    text: 'Lors d’une relève, l’équipe sortante compte, l’équipe entrante confirme. Un écart est daté, attribué et suivi jusqu’à sa résolution. Vous savez qui a encaissé quoi, et quand.',
    cta: 'Voir la caisse H24',
    href: '#caisse',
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
    text: 'Fini les comptes partagés. Chaque personne a son identifiant, son PIN de caisse et ses droits.',
  },
  {
    title: 'Double authentification',
    text: 'Le titulaire et les accès sensibles sont protégés par un code à usage unique sur téléphone.',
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

export const PILOT_STEPS = [
  {
    title: 'Échange',
    text: 'Nous découvrons votre officine : équipes, horaires, moyens de paiement et outils actuels.',
  },
  {
    title: 'Mise en place',
    text: 'Création de votre officine, des comptes de l’équipe et des postes de caisse, avec vous.',
  },
  {
    title: 'Accompagnement',
    text: 'Démarrage en double tenue avec votre outil actuel, puis bascule quand vous êtes prêt.',
  },
];

export const FAQ = [
  {
    q: 'Faut-il installer un logiciel ?',
    a: 'Non. PHARVO est une application web : un navigateur suffit, sur ordinateur ou tablette. Le poste de caisse reste utilisable en cas de coupure Internet.',
  },
  {
    q: 'Que se passe-t-il pendant une coupure Internet ?',
    a: 'Le poste de caisse continue d’enregistrer les ventes. Elles sont synchronisées au retour du réseau, sans doublon, et toute vente incertaine est signalée.',
  },
  {
    q: 'Puis-je limiter ce que fait chaque employé ?',
    a: 'Oui. Vous définissez les droits par rôle et par équipe, avec des limites de montant, d’horaire et de poste. Certaines opérations peuvent exiger une seconde validation.',
  },
  {
    q: 'Mes données sont-elles en sécurité ?',
    a: 'Les données de chaque officine sont cloisonnées, les accès sont nominatifs et protégés, et chaque opération est inscrite dans un journal infalsifiable. Les règles de protection des données personnelles du Sénégal sont prises en compte.',
  },
  {
    q: 'Où en est PHARVO ?',
    a: 'PHARVO est en cours de construction avec un pilote prévu auprès d’officines de Saint-Louis, avant une ouverture au reste du Sénégal.',
  },
];
