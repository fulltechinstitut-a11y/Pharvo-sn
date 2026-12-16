# ADR-0031 — Rayons et emplacements, coordonnées publiques administrables

**Statut** : proposée · **Date** : 2026-12-16 · **Mise en œuvre** : `apps/api/migrations/0025_rayons.sql`, `apps/api/migrations/0026_coordonnees_publiques.sql`, `packages/domain/src/aisles.ts`, `packages/domain/src/public-contacts.ts`, `apps/api/src/catalog/aisles.service.ts`, `apps/api/src/platform/contacts.service.ts`, `apps/backoffice/src/screens/Aisles.tsx`

## Contexte

Mission de finalisation (2026-12-16) demandée par la porteuse du projet :

- **Rayons** : permettre aux officines d'organiser physiquement leurs produits (rayon, puis
  étagère, niveau, emplacement), de filtrer le stock par rayon et de suivre ruptures, seuils et
  péremptions par rayon. Contrainte absolue : le stock reste calculé à partir des mouvements ;
  un changement de rayon ne crée jamais d'entrée ni de sortie.
- **Coordonnées** : afficher téléphone, WhatsApp, e-mail, localisation, site et réseaux sur la
  page À propos et via un bouton WhatsApp, sans rien inventer, modifiables depuis l'espace
  d'administration si l'architecture le permet.

L'ADR-0028 a déjà introduit un **emplacement** libre sur la fiche produit, qui sert de zone
d'inventaire (gel de zone).

## Décision

### Rayons

- Nouvelle table `aisles` (rayon) par officine : nom, description, emplacement dans l'officine,
  statut actif / désactivé. Nom unique dans l'officine, rayons désactivés compris. Jamais de
  suppression (déclencheur `no_delete`) ; RLS par officine comme les autres tables.
- La fiche produit gagne `aisle_id`, `shelf` (étagère), `shelf_level` (niveau) et `slot`
  (emplacement), tous facultatifs. Étagère, niveau et emplacement exigent un rayon (contrainte
  en base).
- **Le nom du rayon devient l'emplacement du produit** (`products.location`). Ainsi le rayon
  est la zone d'inventaire, sans second concept concurrent, et tout le gel d'inventaire de
  l'ADR-0028 s'applique tel quel : un produit ne change pas de rayon, et un rayon ne change pas
  de nom, pendant un inventaire en cours sur l'ancienne ou la nouvelle zone.
- Sans rayon, l'emplacement libre reste disponible (petites officines, données existantes).
- Ranger, déplacer ou renommer n'écrit **aucun mouvement de stock** : seules la fiche produit
  et la table des rayons changent, avec une opération de gouvernance au journal
  (`catalog.product_updated`, `catalog.aisle_created`, `catalog.aisle_updated`,
  `catalog.aisle_archived`, `catalog.aisle_reactivated`).
- Un rayon désactivé n'est plus proposé ; ses produits le gardent tant qu'on ne les change pas.
- Tableau de bord des rayons (`GET /catalog/aisles/overview`) : produits actifs, ruptures
  (stock vendable nul), sous le seuil (stock vendable positif ≤ minimum), péremption proche,
  lots périmés ; ligne « Sans rayon ». Calculé depuis `lot_balances`, comme le reste du stock.
- Droits : consultation `stock:view` ; création, modification, désactivation `stock:configure`
  (comme les familles et la fiche produit).

### Coordonnées publiques

- Table de plateforme `platform_contacts` (une ligne, JSON validé par
  `publicContactsSchema`), sans accès pour le rôle des officines. Chaque enregistrement est
  tracé dans `platform_audit` (avant / après).
- Tant que rien n'est enregistré, l'API renvoie les coordonnées validées le 2026-12-09
  (téléphone, WhatsApp, e-mail) et la localisation « Saint-Louis, Sénégal ». Réseaux et site
  restent vides : un champ vide n'est jamais affiché.
- Lecture publique `GET /api/public/contacts` (servie au site par une réécriture Vercel limitée
  à `/api/public/*`) ; modification `POST /api/platform/contacts` par l'équipe PHARVO
  (double authentification). Liens en `https://` uniquement.
- Le bouton WhatsApp n'apparaît que sur le site et les écrans publics du back-office (ajout
  d'appareil, connexion, inscription), jamais dans les écrans de travail où il pourrait masquer
  une action. Il peut être désactivé depuis l'administration.

## Conséquences

- Deux migrations **additives** (aucune donnée existante modifiée) à appliquer avant ou au
  moment de la mise en ligne de l'API.
- La sauvegarde par officine inclut automatiquement la table `aisles` (découverte par la
  colonne `tenant_id`) ; `platform_contacts` n'est pas une donnée d'officine.
- Un rayon renommé change la zone d'inventaire de ses produits ; le libellé des inventaires
  passés, figé à l'ouverture, ne change pas.
