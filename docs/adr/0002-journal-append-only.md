# ADR-0002 — Journal d'opérations append-only et projections

**Statut** : acceptée · **Date** : 2026-12-08 · **Mise en œuvre** : sprint S1 (`apps/api/migrations/0002_journal.sql`, `apps/api/src/journal`)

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

## Mise en œuvre (S1)

- Rôle `pharvo_app` : seulement `SELECT, INSERT` sur `operations`. L'API ouvre chaque transaction
  métier avec `SET LOCAL ROLE pharvo_app` et `app.tenant_id` (`DatabaseService.withTenant`).
- Triggers `operations_no_update_delete` et `operations_no_truncate` : refus même pour le propriétaire.
- `tenant_chain_heads` : verrou `FOR UPDATE` par officine, qui sérialise les ajouts et garantit
  une numérotation `seq` continue.
- Clé étrangère composite `(tenant_id, linked_operation_id)` : une contre-opération ne peut pas
  viser une opération d'une autre officine (les contrôles de clé étrangère ignorent la RLS).
- Contrainte `counter_operation_has_reason` : motif obligatoire sur toute opération liée.
- Limite connue : un super-utilisateur PostgreSQL peut désactiver les triggers ; c'est le
  chaînage qui détecte alors l'altération (`JournalService.verify`). En production, l'API ne se
  connecte jamais en super-utilisateur.
- Les projections (soldes, stock) arrivent avec les modules qui les utilisent (S4, S7).
