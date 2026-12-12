# ADR-0028 — Inventaire avec gel de zone (1er lot du S12)

**Statut** : proposée · **Date** : 2026-12-12 · **Mise en œuvre** : `apps/api/migrations/0024_inventaire.sql`, `packages/domain/src/inventory.ts`, `apps/api/src/catalog/inventory.service.ts`, `apps/backoffice/src/screens/Inventory.tsx`

## Contexte

Le PRD (F-06) demande de « lancer un inventaire avec gel de zone, comparaison théorique / réel
et validation motivée des écarts ». Critère d'acceptation : chaque écart d'inventaire est
rattaché à une régularisation motivée et à son auteur.

Décisions de la titulaire (2026-12-12) :

- **Découpage du S12 :** trois lots, l'inventaire d'abord. Viennent ensuite les tests de
  fraude, concurrence, charge et panne, puis la sauvegarde / restauration et la documentation.
- **Zone :** un **emplacement physique** (rayon, réserve…), un nouveau champ de la fiche
  produit.
- **Gel :** **tout sauf les ventes**.
- **Comptage :** **aveugle**, puis **validation par une autre personne** que les compteurs.

## Décision

### Emplacement et zone

- La fiche produit porte un **emplacement**, facultatif. Le formulaire propose les emplacements
  déjà utilisés.
- Une zone d'inventaire est un ou plusieurs emplacements, les produits **sans emplacement** ou
  **toute l'officine**.
- Deux inventaires ouverts ne peuvent pas porter sur des zones qui se chevauchent.
- Tant qu'un inventaire est ouvert, un produit de sa zone ne peut pas changer d'emplacement : il
  sortirait de la zone gelée, ou y entrerait.

### Gel

Le gel est posé **en base**, par un déclencheur sur `stock_movements` :

- tant qu'un inventaire est ouvert, tout mouvement d'un produit de sa zone est refusé ;
- seuls passent la vente, le retour client et l'écart d'inventaire ;
- le refus vaut quel que soit le parcours : réception, retour fournisseur, casse, retrait de lot
  périmé, régularisation, ou validation d'une demande en attente ;
- l'API le traduit en `409 inventory_frozen`, avec le nom de l'inventaire.

Les ventes continuent pour que la caisse reste en service H24. Leurs annulations, qui créent
des retours clients, continuent aussi : bloquer une annulation au comptoir serait pire que de
la compter.

### Comptage aveugle

- **Feuille de comptage** (« Stock — Créer ») : elle liste les lots de la zone :
  - ceux qui ont du stock ;
  - ceux d'un produit actif encore valables (on peut en retrouver en rayon) ;
  - ceux déjà comptés.

  Elle ne montre **jamais** le stock théorique.

- **Enregistrement d'un comptage :** il conserve aussi le stock théorique du lot à cet instant,
  lu sous le même verrou que les ventes. Les ventes faites ensuite baissent autant le réel que
  le théorique, donc l'écart reste juste.
- **Recomptage :** chaque comptage ajoute une ligne, et le dernier comptage du lot fait foi.
- **Limite :** le comptage aveugle est une règle d'écran. Une personne qui peut consulter le
  stock voit toujours les soldes ailleurs.

### Revue et validation

- **Revue** (« Stock — Valider ») : pour chaque lot, le théorique au comptage, le compté et
  l'écart, plus la valeur totale des écarts au prix de vente.
- **Conditions pour valider :**
  - tous les lots qui ont du stock sont comptés ; un lot à zéro non compté est réputé à zéro ;
  - chaque écart porte un **motif** ;
  - la personne qui valide **n'a rien compté** dans cet inventaire. C'est vrai aussi pour le
    titulaire : un refus est journalisé comme une auto-validation.
- **À la validation :** les écarts deviennent un mouvement « Écart d'inventaire » par lot,
  rattaché à une opération du journal avec son auteur. Le détail par lot (compté, théorique,
  appliqué, motif) est figé dans la clôture, et la zone est dégelée.
- **Écart borné :** si des ventes ont entre-temps consommé le stock au point qu'un écart négatif
  ferait passer le lot sous zéro, la régularisation s'arrête à zéro. La revue montre l'écart et
  la régularisation appliquée.
- **Abandon :** il est motivé, ne fait bouger aucun stock et dégèle la zone.

### Traçabilité

- **Journal :** les opérations `inventory.open`, `inventory.count`, `inventory.validate` et
  `inventory.cancel` y sont enregistrées.
- **Tables :** les campagnes, comptages et clôtures sont en ajout seul, isolés par officine.

## Conséquences

- **Migration 0024 :** elle ajoute la colonne `products.location`, que l'API lit désormais.
  **Elle doit être appliquée en production avant de déployer ce lot.**
- **Inventaire tournant :** zone par zone, il ne coupe jamais la vente.
- **Lot trouvé en rayon mais absent du système :** il se crée d'abord depuis le catalogue (fiche
  produit, nouveau lot sans quantité), puis se compte.
- **Surplus sur un lot périmé :** l'écart positif est refusé (aucune entrée sur un lot périmé).
  Il faut recompter ou abandonner l'inventaire.
