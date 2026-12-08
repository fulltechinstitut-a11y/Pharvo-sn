# ADR-0005 — Groupes, rôles et matrice de permissions

**Statut** : acceptée · **Date** : 2026-12-08 · **Mise en œuvre** : sprint S3 (`packages/domain/src/permissions.ts`, `apps/api/src/access`, `apps/api/migrations/0004_permissions.sql`)

## Contexte

PRD Epics A et B : « les groupes organisent, les rôles autorisent, les comptes signent ».
Permissions par module et par action, contrôlées côté serveur, limitables par poste, période,
montant ou groupe ; historique des changements de droits consultable par un auditeur.

## Décision

- **Trois axes séparés.**
  - **Groupe** (`groups`) : équipe ou shift, sans identifiant de connexion ni droit.
  - **Affectation** (`group_memberships`) : datée (début, fin), avec une fonction descriptive
    (caissier, préparateur…), un drapeau « responsable » et, pour un remplacement, la personne
    remplacée (date de fin obligatoire).
  - **Rôle** (`roles`) : porte les permissions. Son attribution à un compte (`user_roles`) est
    elle aussi datée.
- **Matrice.**
  - 12 modules × 6 actions : consulter, créer, valider, annuler / demander, exporter, paramétrer.
  - La portée vaut `all`, `team` (membres des groupes dont on est responsable) ou `own`.
  - Une permission est `{ module, action, scope, limits }`.
  - Les définitions sont dans `@pharvo/domain`, partagées par l'API et les écrans.
- **Limites** : postes, groupes (membre actif au moment de l'action), plage horaire à l'heure de
  Dakar (y compris de nuit), période de validité, plafond de montant. Le seuil
  `secondApprovalAboveXof` ne bloque pas : la décision renvoie `requiresSecondApproval`, que les
  opérations sensibles (S9) transformeront en demande en attente.
- **Cumul de rôles** : union des rôles actifs ; quand plusieurs rôles accordent la même action,
  la plus favorable l'emporte (sans double validation d'abord, puis la portée la plus large).
- **Titulaire** : tous les droits, sans rôle. L'enregistrement et le retrait des postes restent
  réservés au titulaire (MFA), même si « Paramètres officine » est délégué.
- **Rôles modèles** : 6 modèles (pharmacien, responsable de shift, caissier, vendeur /
  préparateur, réceptionnaire, auditeur), copiés dans chaque officine à sa création et
  modifiables.
  - Les droits marqués « (d) » dans la matrice du PRD ne sont **pas** accordés par défaut : ils
    sont listés comme délégables.
  - On a interprété « (d) » comme portant sur la dernière action de la case (« C V (d) » :
    consulter accordé, valider délégable). Interprétation à valider avec le porteur du projet et
    le pharmacien référent.
- **Contrôle** :
  - `PermissionsService.require()` relit les droits en base à chaque requête : une attribution,
    un retrait ou un archivage prend effet immédiatement.
  - Il est appelé avant la validation du corps de requête. Tout refus est écrit au journal des
    accès (`access.denied`, avec module, action et motif).
  - Un rôle au contenu invalide n'accorde rien (fermeture par défaut).
- **Anti-escalade** (pour un compte non titulaire) :
  - pas d'auto-attribution de rôle, ni d'auto-affectation à un groupe (une affectation peut
    conditionner des droits limités par groupe) ;
  - pas de modification d'un rôle détenu ou à venir ;
  - pas d'octroi d'une permission qu'on ne détient pas soi-même ;
  - pas d'action sur un compte titulaire ni de création d'un titulaire.
- **Historique** :
  - Les opérations `group.*`, `membership.*`, `role.*` et `user_role.*` sont écrites au journal
    chaîné. `role.updated` porte l'état avant / après, la version et le motif.
  - `GET /governance/history` est réservé à « Rôles et permissions : consulter » ou « Journal
    d'audit : consulter ».
- **Base** :
  - RLS par officine.
  - Ni DELETE ni TRUNCATE : on archive les groupes et les rôles.
  - Un déclencheur n'autorise sur une affectation que sa clôture. Une affectation terminée est
    figée.

## Conséquences

- La composition d'une équipe à un instant passé se reconstitue (`GET /groups/:id/members?at=`),
  ce qui permet d'expliquer les opérations passées.
- Les permissions des rôles sont stockées en JSON validé par l'API, sans table de jointure. C'est
  simple à historiser, mais toute écriture doit passer par l'API.
- Reste à faire :
  - la double validation effective (S9) ;
  - les limites par type d'opération, quand ces types existeront (S6 à S9) ;
  - les écrans de gestion (back-office) ;
  - la validation de la matrice par le porteur du projet et le pharmacien référent (critère
    d'acceptation du PRD).
