# ADR-0032 — Inscription, activation et connexion simplifiées

**Statut** : proposée · **Date** : 2026-12-27 · **Remplace en partie** : ADR-0010 (remise des accès), ADR-0017 (mot de passe provisoire du titulaire) · **Mise en œuvre** : `apps/api/migrations/0027_protection_acces.sql`, `apps/api/migrations/0028_demandes_activation.sql`, `apps/api/src/mail/`, `apps/api/src/identity/{account,tokens,throttle,auth}.service.ts`, `apps/api/src/platform/{platform,activation}.service.ts`, `apps/backoffice/src/screens/{Signup,AccountLinks,Auth,Admin}.tsx`

## Contexte

Une officine validée recevait quatre codes à recopier (poste, secret, identifiant, mot de passe
provisoire), transmis à la main par l'administrateur. Il n'y avait ni e-mail, ni mot de passe
oublié. L'audit a aussi relevé des failles : essais de mot de passe et de code mal limités,
validation d'une officine en plusieurs opérations, mot de passe provisoire imposé par l'écran seul.

## Décision

- **Demande** : officine, ville, adresse, numéro d'autorisation, responsable, e-mail, téléphone. Le
  forfait vient du lien du site ; aucun identifiant n'est demandé.
- **Décisions** : nouvelle, en vérification, informations demandées, validée, refusée. Chaque
  décision est écrite dans `platform_audit` avec son auteur et son motif, et visible dans
  l'historique. Le demandeur est prévenu par e-mail ; sinon l'administrateur est averti que
  l'e-mail n'est pas parti.
- **Activation** : la validation ne crée plus l'officine. Elle envoie un lien (48 h, usage unique,
  seule l'empreinte SHA-256 est stockée). Le responsable choisit son mot de passe : l'officine, son
  compte, son appareil et l'essai de 15 jours naissent alors dans une seule transaction. L'officine
  et l'adresse viennent de la demande en base ; tout champ supplémentaire est refusé.
  L'administrateur ne voit jamais le lien.
- **Connexion** : e-mail et mot de passe. L'adresse désigne un seul compte, donc une seule officine.
  Un appareil connu est reconnu sans rien demander.
- **Code à 6 chiffres du titulaire** : demandé sur chaque nouvel appareil de back-office, puis tous
  les 30 jours. Un mot de passe seul n'ouvre jamais un nouvel appareil. La confiance d'un appareil
  tombe après un mot de passe oublié, et celle des autres appareils après un changement de mot de
  passe. Le poste de caisse garde un code à chaque connexion du titulaire.
- **Mot de passe oublié** : lien d'une heure, même réponse que le compte existe ou non, trois envois
  par quart d'heure et par adresse. Toutes les sessions sont fermées.
- **Comptes existants** : l'identifiant marche toujours, dans le même champ. Le titulaire est invité
  à ajouter son adresse, inscrite seulement après le clic sur le lien reçu.
- **E-mails** : API de Resend ou de Brevo, au choix du réglage. Sans réglage, la validation, le mot de
  passe oublié et l'ajout d'adresse répondent clairement que l'envoi n'est pas configuré.
- **Force brute** : verrouillage du compte après 5 échecs (mot de passe ou code), comptés par la
  base ; un compte verrouillé ne dit plus si le mot de passe est bon ; les identifiants communs à
  plusieurs officines sont limités par essais, sans verrouiller personne.
- **Demandes publiques** : 30 par heure et par adresse IP (au lieu de 5), car plusieurs officines
  peuvent partager une adresse (opérateur mobile, redirection de Vercel). Une seule demande en cours
  par e-mail, même en cas d'envois simultanés. Au-delà de 30 demandes sur 24 h, les suivantes sont
  enregistrées sans accusé de réception, pour garder le quota d'e-mails aux liens d'accès.
- **Mot de passe provisoire** (employés) : le serveur refuse tout au back-office tant qu'il n'est pas
  remplacé.

## Conséquences

- Un prestataire d'e-mail et un nom de domaine vérifié sont nécessaires avant la mise en ligne.
- Quelqu'un qui connaît une adresse peut provoquer le verrouillage de 15 minutes du compte ; c'était
  déjà le cas avec l'identifiant.
- Une personne qui gère deux officines utilise deux adresses.
- Le poste de caisse ne change pas : identifiant et PIN, y compris hors-ligne.
- Les sauvegardes n'emportent ni les liens ni la confiance des appareils. Une sauvegarde faite avant
  les migrations 0027 et 0028 se restaure sur une base au même niveau, comme avant.
