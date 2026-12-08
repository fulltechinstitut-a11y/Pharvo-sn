# PHARVO — Plan de développement

Version 1.0 · 8 décembre 2026 · Sources : PRD v1.0 et cahier des charges renforcé ([docs/sources](sources/))

Ce plan traduit le PRD en architecture, stack, découpage en sprints et stratégie de tests.
Les durées sont indicatives (équipe de référence : 1 développeur principal full-stack, 1 développeur
renfort, 1 designer UX/UI à temps partiel) et seront recalées après l'atelier de cadrage.

---

## 1. Synthèse des documents

**Problème** : officines ouvertes en continu, plusieurs équipes sur une même caisse, responsabilité floue
lors des relais, soldes modifiés sans trace, paiements multiples (espèces, Wave, Orange Money, carte,
crédit, tiers payant) sans rapprochement, coupures Internet et électriques.

**Réponse PHARVO** : un système de **preuve** et de **contrôle interne**, pas seulement de vente/stock.

### 8 principes non négociables (refus en revue si violés)

1. Une seule source de vérité : le journal des opérations validées.
2. Aucune suppression ni modification silencieuse d'une opération validée.
3. Correction par contre-opération liée, avec motif, auteur, date, validation.
4. Comptes individuels, aucun compte partagé.
5. Les groupes organisent, les rôles autorisent, les comptes signent.
6. Caisse H24 : les sessions de responsabilité changent sans interrompre le service.
7. Hors-ligne sans perte ni doublon, incertitude toujours visible.
8. Chaque indicateur financier est explicable par une liste d'opérations.

### Périmètre MVP (Must)

Journal append-only · comptes individuels · caisse H24 à sessions · passation · vente multi-paiement ·
annulation par contre-opération · lots et FEFO · blocage lots périmés · réception fournisseur ·
drill-down des indicateurs · hors-ligne sans perte ni doublon · isolation des officines · MFA gérant.

**Should** : groupes avec remplacements datés, double validation au-delà d'un seuil, inventaire avec gel
de zone, exports PDF / Excel / CSV. **Won't (MVP)** : dépenses, avoirs, crédits clients avancés,
exports comptables, mobile, multi-officines consolidé, intégrations grossistes / opérateurs.

### Benchmark WinPharma (référence marché, France)

| WinPharma propose                                                           | Pertinence pour PHARVO                                                        | Lot                                   |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------- |
| Commandes automatisées (winAutopilote), contrôle commandé / livré / facturé | Forte : suggestions de commande sur seuils, rapprochement réception / facture | V1 (suggestions), V2 (EDI grossistes) |
| Statistiques, marges, performance équipe (winStat)                          | Forte, mais toujours avec drill-down (notre différenciateur)                  | MVP (indicateurs) → V1 (marges)       |
| Cahier de liaison d'équipe (winTeam)                                        | Utile pour les passations H24                                                 | V1 (commentaires de passation au MVP) |
| Vente mobile au comptoir, automate d'encaissement                           | Faible au démarrage                                                           | V2                                    |
| Sauvegarde temps réel, serveur de secours                                   | Forte : rejoint notre exigence hors-ligne / restauration < 4 h                | MVP                                   |
| Lecture d'ordonnance, Ségur, HAS                                            | Spécifique France, hors périmètre (pas de dossier patient)                    | Exclu                                 |

**Positionnement** : WinPharma est un logiciel Windows riche en automatisations ; PHARVO se différencie par
la **traçabilité individuelle**, la **caisse H24 à passations**, le **rapprochement des paiements
mobiles africains** et le **SaaS hors-ligne first** adapté aux coupures.

---

## 2. Architecture cible

```
┌─────────────────────────┐   ┌───────────────────────────┐
│ Poste de caisse (PWA)   │   │ Back-office gérant (web)  │
│ React · IndexedDB (Dexie)│   │ React · drill-down        │
│ File de sync + UUID     │   │ admin · rapports · audit  │
└────────────┬────────────┘   └─────────────┬─────────────┘
             │ HTTPS (commandes idempotentes)│
        ┌────▼───────────────────────────────▼────┐
        │ API métier (NestJS)                      │
        │ AuthN (mot de passe, PIN, TOTP MFA)      │
        │ AuthZ (permissions module × action)      │
        │ Commandes → validation → journal         │
        │ Endpoint /sync idempotent + conflits     │
        └────┬───────────────────────────┬─────────┘
             │                           │
   ┌─────────▼──────────┐      ┌─────────▼──────────┐
   │ PostgreSQL 16      │      │ Workers (BullMQ)   │
   │ RLS par officine   │      │ exports PDF/XLSX   │
   │ journal append-only│      │ alertes péremption │
   │ chaînage SHA-256   │      │ projections        │
   │ projections        │      └────────────────────┘
   └────────────────────┘
```

### Choix techniques proposés (à confirmer par le développeur principal)

| Couche      | Choix                                                       | Justification                                                                                                  |
| ----------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Langage     | TypeScript partout                                          | Types partagés caisse / API / back-office (schémas d'opérations)                                               |
| Monorepo    | pnpm workspaces + Turborepo                                 | `apps/api`, `apps/pos`, `apps/backoffice`, `packages/domain`, `packages/ui`                                    |
| API         | NestJS + Fastify                                            | Modules, guards de permissions, validation (zod)                                                               |
| Accès BD    | Kysely (SQL typé) + migrations SQL                          | Contrôle fin des triggers, RLS, transactions SERIALIZABLE                                                      |
| Base        | PostgreSQL 16                                               | ACID, RLS multi-tenant, `REVOKE UPDATE, DELETE` sur le journal                                                 |
| Files       | Redis + BullMQ                                              | Exports, alertes, recalcul de projections                                                                      |
| Front       | React + Vite + TanStack Query/Router + Tailwind + shadcn/ui | Rapide, accessible, clavier                                                                                    |
| Hors-ligne  | PWA + Dexie (IndexedDB) + Service Worker                    | À valider par prototype ; repli **Tauri** (coquille desktop) pour impression ESC/POS, tiroir, stockage robuste |
| Auth        | argon2id, PIN haché, TOTP (MFA), sessions révoquables       | Exigences §14                                                                                                  |
| Exports     | Puppeteer (PDF), ExcelJS (XLSX), CSV                        | Métadonnées d'extraction incluses                                                                              |
| Tests       | Vitest, Testcontainers (PG), Playwright, k6                 | Unitaires, intégration, E2E, charge                                                                            |
| CI/CD       | GitHub Actions                                              | Lint, tests, tests d'isolation multi-tenant, build                                                             |
| Hébergement | Docker ; localisation à décider (Sénégal vs UE)             | Dépend de la CDP / loi 2008-12                                                                                 |

### Modèle de données — noyau « journal d'abord »

- `operations` : `id (uuid client)`, `tenant_id`, `type`, `payload jsonb`, `amount_xof`, `author_id`,
  `validator_id`, `device_id`, `cash_session_id`, `linked_operation_id`, `reason`, `local_ts`, `server_ts`,
  `sync_status`, `prev_hash`, `hash`. Aucun `UPDATE`/`DELETE` (droits révoqués + trigger de refus).
- Projections recalculables : `cash_balances`, `stock_by_lot`, `receivables`, `daily_revenue`.
- Référentiel : `tenants`, `users`, `groups`, `assignments` (datées), `roles`, `permissions`,
  `devices`, `cash_registers`, `cash_sessions`, `handovers`, `products`, `lots`, `suppliers`,
  `receptions`, `anomalies`, `approval_requests`, `audit_access_log`.
- Montants en **entiers XOF** (pas de flottants). Horodatage UTC, affichage `Africa/Dakar`.

---

## 3. Phases et portes de décision

| Phase                      | Durée indicative                | Sortie / porte                                                                                                              |
| -------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| **0. Immersion terrain**   | 3–4 sem.                        | 8–10 officines observées, réponses aux questions ouvertes (§20 PRD), inventaire matériel                                    |
| **1. Cadrage & prototype** | 4–6 sem.                        | Règles métier validées (pharmacien, juriste), maquettes, **prototype hors-ligne sur matériel réel** → décision PWA vs Tauri |
| **2. Développement MVP**   | ~24 sem. (12 sprints de 2 sem.) | Recette des 6 familles de tests sur matériel pilote                                                                         |
| **3. Pilote**              | 8–12 sem.                       | 2–3 officines de Saint-Louis, double tenue, 4 dernières semaines sans écart inexpliqué                                      |
| **4. Bascule & V1**        | continu                         | Bascule définitive, lot V1, extension Sénégal                                                                               |

Le développement de l'infrastructure (Sprint 0–2) peut démarrer pendant la phase 1, car il ne dépend
pas des règles pharmaceutiques à valider.

---

## 4. Découpage du MVP en sprints

Chaque sprint livre une fonctionnalité démontrable, avec tests automatisés.

| Sprint  | Thème                           | Contenu principal                                                                                                                                                              | Epics                  |
| ------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------- |
| **S0**  | Fondations                      | Monorepo, CI GitHub Actions, Docker Compose (PG, Redis), conventions, ADR, environnements test / prod séparés                                                                  | —                      |
| **S1**  | Journal & multi-tenant          | Table `operations` append-only, chaînage de hachages + test d'altération, RLS par officine, tests d'accès croisé en CI                                                         | Principes, §14         |
| **S2**  | Identité & sécurité             | Comptes nominatifs, mot de passe, PIN, MFA TOTP gérant, sessions révocables (< 60 s), journal des connexions, appareils enregistrés                                            | A-01, A-02, A-12       |
| **S3**  | Groupes & permissions           | Groupes, affectations datées, responsable de groupe, rôles modèles, matrice module × action, limites (montant, poste, période), historique des droits                          | A-03→A-09, B-01→B-06   |
| **S4**  | Catalogue & stock               | Produits, code-barres, familles, prix, lots, péremptions, mouvements typés, projection stock par lot, aucune saisie directe de solde                                           | F-01, F-08             |
| **S5**  | Réceptions fournisseurs         | Fournisseurs, bons, attendu / reçu, lots, écarts, retours fournisseurs, alertes rupture / péremption                                                                           | F-02, F-05             |
| **S6**  | Poste de caisse — vente         | Écran vente clavier + scanner, FEFO, blocage périmés, panier, multi-paiement, ticket, < 1 s après scan, < 30 s par vente                                                       | D-01, D-02, F-03, F-04 |
| **S7**  | Caisse H24                      | Postes, sessions de caisse, fonds initial, fonds théorique temps réel, verrouillage auto, réauthentification, sessions simultanées                                             | C-01, C-05→C-07, D-04  |
| **S8**  | Passation & clôture             | Passation 2 personnes, comptage par coupure, rapprochement par moyen, écart rattaché au sortant, réserve → anomalie, rapport imprimable, clôture journalière (rapport)         | C-02→C-04              |
| **S9**  | Opérations sensibles            | Annulation / remboursement par contre-opération, remises, changement de prix, entrées / sorties caisse, double validation, file de validations, interdiction d'auto-validation | E, B-04                |
| **S10** | Hors-ligne & sync               | IndexedDB, file de sync, UUID, idempotence serveur, statuts (local, envoyé, confirmé, rejeté, conflit), conflits visibles (dernier article), PIN hors-ligne                    | H                      |
| **S11** | Tableau de bord & investigation | 9 indicateurs avec formule / période / source, drill-down 3 clics, filtres, recherche, badges non-définitifs, exports PDF / Excel / CSV avec métadonnées, journal d'audit      | G, D-03, D-05          |
| **S12** | Inventaire & durcissement       | Inventaire avec gel de zone, écarts motivés, tests de charge, tests de fraude, scénario coupure 8 h, panne électrique, sauvegarde / restauration < 4 h, documentation          | F-06, §15, §18         |

### Dépendances critiques

- S1 (journal) bloque tout le reste : il fixe le format d'opération partagé par caisse et API.
- S6–S8 dépendent de la **décision PWA / Tauri** (fin de phase 1).
- S9–S11 dépendent des **règles validées** (seuils, motifs, TVA, crédit, tiers payant) : elles restent
  **paramétrables** et marquées « à valider » tant que non confirmées — jamais codées en dur.

---

## 5. Stratégie de tests (recette PRD §18)

| Famille                | Tests automatisés                                                                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Fonctionnels           | E2E Playwright : vente multi-paiement, passation avec écart, annulation validée, réception avec lots                                      |
| Fraude & contournement | Appels API sans permission (refus + journalisation), auto-validation, tentative d'UPDATE sur journal ou solde, accès à une autre officine |
| Concurrence            | Dernier article vendu sur 2 postes → conflit visible ; 2 sessions simultanées                                                             |
| Coupure réseau         | Simulation 8 h hors-ligne, renvois multiples (1 seule écriture), reconnexion intermittente                                                |
| Panne électrique       | Kill du poste pendant une vente, redémarrage, aucune perte d'opération validée                                                            |
| Restauration           | Restauration complète d'une officine depuis sauvegarde chiffrée < 4 h                                                                     |

Tests permanents en CI : isolation multi-tenant, intégrité du chaînage, recalcul des projections
depuis le journal (le CA recalculé doit égaler le CA affiché).

---

## 6. Organisation et gouvernance

- **Git** : branche `main` protégée, branches `feat/*`, PR avec revue, Conventional Commits.
- **Comité produit** toutes les 2 semaines (fin de sprint) : porteur du projet, développeur principal,
  pharmacien référent, représentant officine pilote.
- Chaque règle métier a un statut : proposée → validée → développée → testée → acceptée
  (registre `docs/regles-metier.md` à créer en phase 1).
- **Définition de « terminé »** : code revu, tests verts, permission vérifiée côté API, opération
  journalisée, aucun solde éditable, documentation mise à jour.

---

## 7. Risques principaux et parades

| Risque                                       | Parade                                                                  |
| -------------------------------------------- | ----------------------------------------------------------------------- |
| Règles réglementaires codées sans validation | Paramétrage + statut « à valider », validation pharmacien / juriste     |
| PWA insuffisante pour la caisse              | Prototype sur matériel réel en phase 1, repli Tauri                     |
| Conflits multi-postes                        | Idempotence, conflits visibles, tests de concurrence                    |
| Paiements mobiles non confirmables           | Saisie de référence, statut « en attente », rapprochement manuel au MVP |
| Matériel hétérogène                          | Liste de compatibilité établie pendant l'immersion                      |
| Gonflement du périmètre                      | Arbitrage par le comité produit, V1 après validation terrain            |

---

## 8. Questions à trancher avant S6

1. Les officines pilotes fonctionnent-elles réellement 24/24 ? Horaires exacts des shifts ?
2. Un tiroir partagé ou plusieurs postes / tiroirs ? Ventes simultanées sur plusieurs postes ?
3. À la passation, le fonds espèces est-il remis intégralement, partiellement ou laissé dans le tiroir ?
4. Qui accepte une passation avec réserve et qui traite l'écart ?
5. Moyens de paiement réellement utilisés et mode de confirmation (Wave, Orange Money) ?
6. Traitement des crédits clients, IPM, assurances ?
7. Opérations réglementées exigeant une validation pharmaceutique ?
8. Politique de conservation des données, hébergement, formalités CDP ?
9. Matériel disponible (PC, imprimantes ticket, scanners, tiroirs, onduleurs) ?
10. Durée de coupure à supporter ? Pharmacien référent et juriste désignés ?

---

## 9. Prochaines étapes immédiates

1. Valider ce plan et la stack en comité produit.
2. Lancer l'immersion terrain avec la grille des questions §8.
3. Démarrer **S0** (fondations) en parallèle : monorepo, CI, Docker, ADR-001 « journal append-only ».
4. Construire le prototype hors-ligne de caisse sur le matériel pilote.
