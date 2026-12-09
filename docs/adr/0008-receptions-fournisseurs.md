# ADR-0008 — Réceptions, fournisseurs et retours

**Statut** : proposée · **Date** : 2026-12-09 · **Mise en œuvre** : `packages/domain/src/reception.ts`, `apps/api/migrations/0007_receptions.sql`, `apps/api/src/reception/`, écran `apps/backoffice/src/screens/Receptions.tsx`

## Contexte

Le sprint S5 livre les réceptions fournisseurs (PRD F-02), les fournisseurs et les retours
(F-07), et complète les alertes de stock (F-05) avec le surstock. Une réception est le moment où
le stock entre : une erreur ou une fraude à cet endroit (quantité gonflée, lot inventé, produit
périmé accepté) se retrouve ensuite dans toutes les ventes.

## Décision

- **Brouillon, puis validation.** Un bon de livraison se saisit en brouillon : pour chaque
  produit, quantité attendue, reçue et abîmée, numéro de lot, péremption, prix d'achat. Un
  brouillon ne touche jamais le stock et se modifie librement (avec contrôle de version).
- **Séparation des tâches.** Le réceptionnaire saisit (`reception:create`). La validation, qui
  fait entrer le stock, demande `reception:validate` (pharmacien, titulaire). Le journal garde les
  deux noms.
- **Validation atomique.** En une transaction : contrôles (lot, péremption, lot non périmé,
  abîmé ≤ reçu), écriture au journal, création des lots manquants (rattachés au fournisseur et au
  bon), mouvements `reception` de la quantité acceptée (reçu − abîmé). Une même livraison d'un lot
  existant complète ce lot.
- **Écarts conservés.** Manquants, surplus et abîmés sont calculés par le domaine et figés avec la
  réception. Les unités abîmées n'entrent pas en stock.
- **Réception figée.** Une réception validée ou annulée ne se modifie plus ; des triggers le
  garantissent en base. Un brouillon s'annule avec motif ; rien ne se supprime.
- **Doublon refusé.** Un même numéro de bon ne peut être saisi deux fois pour un fournisseur
  (hors bons annulés).
- **Retours fournisseurs.** Un retour sort des quantités de lots précis, avec motif
  (`reception:validate`). Il est permis sur un lot périmé. Le stock d'un lot ne passe jamais sous
  zéro.
- **Fournisseurs.** Fiche simple ; modification avec motif ; archivage au lieu de suppression,
  refusé tant qu'un brouillon est ouvert.
- **Surstock.** Un stock maximum facultatif par produit ; au-delà, alerte « surstock ».

## Conséquences

- La valeur d'achat d'une réception (`accepted_value_xof`) est **indicative** : la dette
  fournisseur, les avoirs et les paiements seront traités avec les règles comptables, à valider
  par l'expert-comptable.
- Les commandes fournisseurs (attendu pré-rempli depuis une commande) viendront plus tard ; pour
  l'instant l'attendu se recopie du bon.
