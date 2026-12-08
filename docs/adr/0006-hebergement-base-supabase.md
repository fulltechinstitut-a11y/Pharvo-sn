# ADR-0006 — Base de données hébergée sur Supabase (PostgreSQL managé)

**Statut** : proposée · **Date** : 2026-12-08 · **Mise en œuvre** : `apps/api/src/database/pg-config.ts`, `apps/api/migrations/0005_fermeture_api_publique.sql`, guide `docs/deploiement-supabase.md`

## Contexte

L'API a besoin d'une base PostgreSQL 16+ hébergée, sauvegardée et accessible depuis le serveur
d'application, avant les sprints métier (S4 catalogue et stock). Le porteur du projet souhaite
utiliser Supabase.

Supabase fournit un PostgreSQL complet, plus des services optionnels : API REST automatique
(PostgREST), authentification, stockage de fichiers. PHARVO a déjà sa propre authentification
(ADR 0004), ses permissions (ADR 0005) et un rôle applicatif `pharvo_app` soumis à la RLS.

## Décision

- **Supabase sert uniquement de PostgreSQL managé.** Ni Supabase Auth, ni l'API REST, ni le
  stockage ne sont utilisés. Tout accès aux données passe par l'API PHARVO.
- **API REST de Supabase désactivée** dans le tableau de bord (Data API). En complément, la
  migration `0005` retire aux rôles `anon`, `authenticated` et `service_role` tous les droits,
  présents et futurs, sur les tables, séquences et fonctions du schéma `public`. Les clés
  `anon` et `service_role` du projet ne sont jamais utilisées ni stockées par PHARVO.
- **Connexion par le « session pooler »** (Supavisor, port 5432) : compatible IPv4, et nos
  transactions (`SET LOCAL ROLE pharvo_app`, `app.tenant_id`) fonctionnent à l'identique.
- **TLS vérifié.** `DATABASE_SSL_CA` pointe vers le certificat d'autorité téléchargé depuis
  Supabase : la connexion est chiffrée et l'identité du serveur est vérifiée. Aucune option ne
  permet de désactiver cette vérification.
- **Région** : Europe, la plus proche du Sénégal parmi celles proposées (Paris `eu-west-3` de préférence ; le projet de développement `pharvo-dev` est à Francfort, `eu-central-1`).
- **Migrations** : appliquées par `pnpm db:migrate` depuis un poste de confiance ou la CI de
  déploiement, jamais depuis l'éditeur SQL du tableau de bord.

## Conséquences

- Les données de santé et personnelles des officines sont hébergées hors du Sénégal. Avant le
  pilote, faire valider par le juriste la conformité à la loi 2008-12 et les formalités auprès de
  la CDP (déclaration ou autorisation de transfert), et prévoir les clauses contractuelles.
- L'offre gratuite met le projet en pause après une semaine d'inactivité et ne conserve pas de
  sauvegardes exploitables : elle convient au développement, pas au pilote (offre payante avec
  sauvegardes quotidiennes, voire restauration à un instant donné).
- Rien n'est propre à Supabase dans le code : changer d'hébergeur PostgreSQL ne demande que
  `DATABASE_URL` et `DATABASE_SSL_CA`.
