# ADR-0010 — Inscription en ligne, abonnements et administration PHARVO

**Statut** : proposée · **Date** : 2026-12-09 · **Mise en œuvre** : `packages/domain/src/platform.ts`, `apps/api/migrations/0009_inscription_abonnements.sql`, `apps/api/src/platform/`, écrans `apps/backoffice/src/screens/Signup.tsx` et `Admin.tsx`

## Contexte

Jusqu'ici, une officine était créée par une commande lancée par un développeur. La stratégie
commerciale demande une inscription en ligne, un essai gratuit de 15 jours, puis un accès selon
le forfait payé. La titulaire du projet a choisi : inscription par e-mail, **validation manuelle**
de chaque officine par l'équipe PHARVO, accès bloqué à la fin de l'essai sans abonnement. Aucun
prestataire d'e-mail, de SMS ni de paiement n'est encore branché.

## Décision

- **Demande publique.** Une officine remplit le formulaire (`/#/inscription` du back-office) :
  officine, titulaire, e-mail, téléphone, identifiant souhaité, forfait envisagé. Aucun compte
  n'est créé. Protections : champ piège anti-robot, 5 demandes par adresse IP et par heure (30
  depuis l'ADR-0032), une
  seule demande en attente par e-mail.
- **Validation par l'équipe PHARVO.** Dans l'espace d'administration (`/#/admin`), la demande
  est vérifiée (appel, autorisation d'exercer) puis validée ou refusée avec motif. La validation
  crée l'officine, le compte titulaire, le premier poste back-office et démarre l'essai. Une
  réservation préalable empêche deux validations simultanées de créer deux officines.
- **Remise des accès.** Faute de service d'e-mail, les accès (poste, identifiant, mot de passe
  provisoire) s'affichent une seule fois à l'administrateur, qui les transmet au titulaire par un
  canal sûr. Le titulaire active ensuite la double authentification et change son mot de passe.
- **Abonnement.** Une ligne par officine : forfait, statut (`trial`, `active`, `suspended`), fin
  d'essai, date de fin payée. Historique en ajout seul. Les officines créées avant cette version
  (pilotes) n'ont pas d'abonnement et ne sont pas bloquées.
- **Blocage.** À la connexion et à chaque requête, l'API refuse l'accès (402,
  `subscription_inactive`) si l'essai est terminé, la période payée échue ou l'officine
  suspendue. Le message indique comment contacter PHARVO.
- **Paiements.** Le paiement en ligne n'existe pas encore. L'administrateur enregistre un
  paiement réellement reçu (forfait, date de fin, montant, référence) ; aucun paiement n'est
  simulé.
- **Comptes de l'équipe PHARVO.** Distincts des comptes d'officine (table, sessions et jeton
  séparés), créés en ligne de commande (`pnpm platform:admin`), mot de passe provisoire à changer,
  double authentification obligatoire, sessions de 8 h (30 min d'inactivité), verrouillage après
  5 échecs. Toutes les actions sont écrites dans `platform_audit` (ajout seul).
- **Isolation.** Le rôle applicatif des officines n'a aucun accès aux tables de la plateforme,
  sauf la lecture de l'abonnement de sa propre officine.

## Conséquences

- Quand un service d'e-mail sera choisi, la confirmation de l'adresse et l'envoi des accès
  pourront être automatisés sans changer le parcours.
- Le nombre de postes simultanés par forfait n'est pas encore appliqué : prochaine étape.
- Le paiement en ligne remplacera la saisie manuelle quand un compte marchand sera ouvert.
