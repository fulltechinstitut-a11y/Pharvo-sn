# ADR-0007 — Catalogue, lots et stock par mouvements typés

**Statut** : proposée · **Date** : 2026-12-09 · **Mise en œuvre** : `packages/domain/src/stock.ts`, `apps/api/migrations/0006_catalogue_stock.sql`, `apps/api/src/catalog/`, écrans `apps/backoffice/src/screens/Catalog.tsx` et `Stock.tsx`

## Contexte

Le sprint S4 livre le catalogue et le stock (PRD F-01, F-08) : produits, codes-barres, familles,
prix, lots avec date de péremption. Le stock est la cible la plus fréquente des fraudes et des
erreurs en officine : on « corrige » un solde, et l'écart disparaît. Le PRD interdit donc toute
saisie directe d'un solde, et demande que chaque quantité soit justifiée.

Les ventes (S6), les réceptions (S5) et l'inventaire (S12) produiront plus tard leurs propres
mouvements. Le modèle doit les accueillir sans être revu.

## Décision

- **Le stock est suivi par lot.** Un lot est identifié par son produit, son numéro et sa date de
  péremption. Il n'a pas de colonne « quantité ».
- **La quantité est une projection.** La vue `lot_balances` additionne les mouvements de chaque
  lot. Rien d'autre ne fait foi.
- **Mouvements typés.** Il y a dix types : reprise initiale, réception, vente, retour client,
  retour fournisseur, casse, péremption, inventaire, transfert, régularisation. Chaque type a une
  règle dans le domaine (`MOVEMENT_RULES`) : son sens (entrée, sortie ou les deux), s'il se saisit
  à la main, la permission demandée, s'il est permis sur un lot périmé, et si un motif est
  obligatoire. Les contraintes `CHECK` de la base vérifient aussi le signe de la quantité.
- **Saisie manuelle limitée.** Quatre types seulement se saisissent dans le back-office :
  - reprise initiale, casse et péremption, avec `stock:create` ;
  - régularisation, avec `stock:validate` et un motif obligatoire.
    Les autres types viendront de leur propre parcours (vente, réception, inventaire).
- **Append-only.** Les lots et les mouvements ne se modifient ni ne se suppriment. Des triggers
  le garantissent, même pour le propriétaire de la base. Chaque lot et chaque mouvement référence
  l'opération du journal (ADR 0002) qui l'a créé : auteur, horodatage et chaînage.
- **Stock jamais négatif.** Deux protections se cumulent :
  - le service verrouille les lots concernés (`pg_advisory_xact_lock`, dans un ordre fixe) et
    refuse toute sortie supérieure au solde ;
  - un trigger différé de la base revérifie le solde à la validation de la transaction.
- **Péremption.** La date du jour est celle de Dakar. Un lot est « bientôt périmé » 90 jours
  avant sa date, et « périmé » le lendemain de sa date. Sur un lot périmé :
  - toute entrée est refusée ;
  - seules la casse, la péremption, le retour fournisseur, l'inventaire et la régularisation
    restent possibles ;
  - le choix des lots à vendre (FEFO, `pickFefo`) l'exclut.
- **Prix.** Les prix sont en entiers XOF (ADR 0003). Changer le prix d'un produit existant
  demande en plus `discount_price:validate`. L'opération est journalisée
  (`catalog.price_changed`) avec l'avant, l'après et le motif.
- **Codes-barres.** Un code actif appartient à un seul produit de l'officine. Archiver un produit
  libère ses codes ; rien n'est supprimé.
- **Réglementation.** Ordonnance, liste et notes sont enregistrées et affichées avec la mention
  « à valider ». Elles ne bloquent encore aucune vente : les règles seront validées par le
  pharmacien référent avant d'être appliquées.
- **Dates de calendrier.** Les colonnes `DATE` (péremption) sont lues telles quelles
  (« AAAA-MM-JJ ») et non converties en objet `Date`. Sinon elles se décaleraient d'un jour
  selon le fuseau du serveur.

## Conséquences

- On ne peut pas « corriger » un stock en silence. Tout écart reste visible dans l'historique du
  produit, avec son auteur et son motif.
- Le stock d'un produit se recalcule à chaque lecture. Le volume d'une officine (quelques
  milliers de lots) le permet sans difficulté. Si besoin, une vue matérialisée pourra être
  ajoutée plus tard sans changer le modèle.
- S5 (réceptions), S6 (ventes) et S12 (inventaire) n'ont qu'à produire des mouvements de leur
  type, avec la même fonction de service.
- Une erreur de saisie ne s'efface pas : elle se compense par un mouvement contraire, motivé.
