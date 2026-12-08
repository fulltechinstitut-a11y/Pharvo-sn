# ADR-0001 — Monorepo TypeScript (pnpm + Turborepo)

**Statut** : proposée · **Date** : 2026-12-08

## Contexte

Le poste de caisse, le back-office et l'API partagent le même format d'opération. Une divergence
entre le poste (hors-ligne) et le serveur provoquerait rejets ou doublons à la synchronisation.

## Décision

- Un seul dépôt : `apps/api` (NestJS + Fastify), `apps/pos`, `apps/backoffice` (React + Vite),
  `packages/domain` (types, schémas zod, règles pures partagées).
- pnpm workspaces pour les dépendances, Turborepo pour orchestrer build / lint / tests avec cache.
- TypeScript strict partout.

## Conséquences

- Une modification du format d'opération casse la compilation de toutes les apps concernées : voulu.
- `packages/domain` ne doit contenir que du code pur (pas d'accès réseau ni base), utilisable
  dans le navigateur et dans Node.
