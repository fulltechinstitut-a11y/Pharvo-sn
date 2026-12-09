# ADR-0002 — Journal d'opérations append-only et projections

**Statut** : proposée · **Date** : 2026-12-08 · **Mise en œuvre** : sprint S1

## Contexte

Principes 1 à 3 et 8 du PRD : une seule source de vérité, aucune modification silencieuse,
corrections par contre-opération, chaque indicateur explicable.

## Décision

- Table `operations` en PostgreSQL : insertion seule. `UPDATE` et `DELETE` sont révoqués au rôle
  applicatif et refusés par trigger.
- Chaque ligne porte `prev_hash` et `hash = SHA-256(prev_hash || JSON canonique)` par officine
  (`packages/domain/src/hash-chain.ts`). Un test d'altération tourne en CI.
- Identifiant = UUID généré par le poste ; l'insertion est idempotente (`ON CONFLICT (id) DO NOTHING`).
- Soldes de caisse, stock par lot, CA et créances sont des **projections** recalculables
  depuis le journal ; un test vérifie que le recalcul complet égale la projection.
- Isolation multi-tenant par Row-Level Security sur `tenant_id`.

## Conséquences

- Aucun écran ne peut saisir un solde : seules des opérations typées existent.
- Les erreurs se corrigent par contre-opération liée (`linked_operation_id` + motif).
- La maintenance technique ne dispose d'aucune fonction de réécriture ; toute intervention est
  journalisée.
