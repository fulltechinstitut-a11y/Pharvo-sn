# Contribuer à PHARVO

## Prérequis

- Node.js ≥ 22, pnpm 9 (`corepack enable` ou `corepack pnpm …`)
- Docker Desktop (PostgreSQL 16 et Redis en local)

## Démarrage

```bash
pnpm install
cp .env.example .env   # puis renseigner MFA_ENCRYPTION_KEY
pnpm db:up          # PostgreSQL + Redis
pnpm db:migrate
# Créer une officine de test (affiche une seule fois le mot de passe et le secret du poste)
pnpm --filter @pharvo/api tenant:bootstrap --name "Pharmacie test" --owner-name "Titulaire Test" --owner-login titulaire
pnpm dev            # API :3000 · caisse :5173 · back-office :5174
```

## Vérifications (identiques à la CI)

```bash
pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

## Règles

- Branches `feat/*`, `fix/*`, `docs/*` ; jamais de commit direct sur `main`.
- Messages au format Conventional Commits (`feat(api): …`, `fix(pos): …`).
- Définition de « terminé » : code revu, tests verts, permission vérifiée côté API, opération
  journalisée, aucun solde éditable, documentation à jour.
- Toute règle pharmaceutique, fiscale ou juridique non validée reste **paramétrable** et marquée
  « à valider » : jamais codée en dur.
- Décision d'architecture → nouvel ADR dans `docs/adr/`.
