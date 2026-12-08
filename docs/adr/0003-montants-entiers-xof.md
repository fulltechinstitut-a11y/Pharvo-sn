# ADR-0003 — Montants en entiers XOF et horodatage UTC

**Statut** : proposée · **Date** : 2026-12-08

## Décision

- Tous les montants sont des entiers en francs CFA (XOF n'a pas de subdivision) : type `Xof`
  dans `packages/domain`, colonnes `bigint` en base. Aucun flottant.
- Tous les horodatages sont stockés en UTC (`timestamptz`) ; l'affichage et les rapports
  utilisent le fuseau `Africa/Dakar`, indiqué explicitement (PRD §9).
- Chaque opération garde l'horodatage local du poste et l'horodatage serveur.
