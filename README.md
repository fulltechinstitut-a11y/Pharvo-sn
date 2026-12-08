<p align="center"><img src="assets/logo-pharvo.png" alt="PHARVO" width="160"></p>

# PHARVO — Gestion d'officine SaaS

> « Chaque chiffre a une origine. Chaque opération a un responsable. Chaque écart peut être investigué. »

PHARVO est une web application SaaS de gestion d'officine de pharmacie, conçue pour le Sénégal (pilote : Saint-Louis).
Sa valeur centrale est **la preuve** : les soldes de caisse, de stock et de créances sont calculés à partir d'un
**journal d'opérations append-only**, jamais saisis directement.

## Points clés du MVP

- Caisse **H24** à sessions de responsabilité successives et **passation** formalisée entre caissiers
- **Comptes individuels** — groupes (équipes), rôles (permissions) et utilisateurs séparés
- Vente **multi-paiement** (espèces, Wave, Orange Money, carte, crédit, tiers payant) avec rapprochement séparé
- Annulations par **contre-opération** motivée, double validation au-delà d'un seuil
- Stock par **lots**, FEFO, blocage des lots périmés, réceptions fournisseurs, inventaire
- Tableau de bord avec **drill-down** jusqu'à l'opération source
- **Hors-ligne** sans perte ni doublon (file de synchronisation idempotente)
- Multi-tenant isolé (PostgreSQL RLS), MFA gérant, journal chaîné par hachage

## Documentation

| Document                                                               | Contenu                                                             |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------- |
| [docs/PLAN_DEVELOPPEMENT.md](docs/PLAN_DEVELOPPEMENT.md)               | Plan de développement : architecture, stack, phases, sprints, tests |
| [docs/sources/PHARVO - PRD.pdf](docs/sources/)                         | Product Requirements Document v1.0                                  |
| [docs/sources/PHARVO - Cahier des charges renforce.pdf](docs/sources/) | Cahier des charges renforcé (déc. 2026)                             |

## Statut

Sprint S0 (fondations) : monorepo, API NestJS, caisse et back-office React, CI. Voir [CONTRIBUTING.md](CONTRIBUTING.md) pour démarrer.

| Dossier           | Rôle                                                                      |
| ----------------- | ------------------------------------------------------------------------- |
| `apps/api`        | API métier NestJS + Fastify, migrations SQL                               |
| `apps/pos`        | Poste de caisse (React, PWA hors-ligne à venir)                           |
| `apps/backoffice` | Back-office gérant (React)                                                |
| `packages/domain` | Types et règles partagés : opérations, montants XOF, chaînage de hachages |
| `docs/adr`        | Décisions d'architecture                                                  |

Interface en français · montants en FCFA (XOF) · fuseau `Africa/Dakar`.
