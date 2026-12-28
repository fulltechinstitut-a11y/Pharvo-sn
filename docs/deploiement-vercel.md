# Mise en ligne sur Vercel

PHARVO est mis en ligne en **4 projets Vercel**, tous reliés au même dépôt GitHub. Chaque
projet a son dossier racine (_Root Directory_) et son fichier `vercel.json`.

| Projet Vercel       | Dossier racine    | Rôle                                       | Adresse prévue                         |
| ------------------- | ----------------- | ------------------------------------------ | -------------------------------------- |
| `pharvo-api`        | `apps/api`        | API (fonction Vercel, région Francfort)    | `https://pharvo-api.vercel.app`        |
| `pharvo-backoffice` | `apps/backoffice` | Back-office du titulaire                   | `https://pharvo-backoffice.vercel.app` |
| `pharvo-caisse`     | `apps/pos`        | Poste de caisse                            | `https://pharvo-caisse.vercel.app`     |
| `pharvo-sn`         | `apps/site`       | Site vitrine (projet déjà existant, réglé) | `https://pharvo-sn.vercel.app`         |

Le back-office et la caisse appellent `/api/...` sur **leur propre adresse**. Vercel transmet ces
appels à `pharvo-api` (règle `rewrites` de leur `vercel.json`). Il n'y a donc ni CORS ni jeton
exposé à un autre domaine. Si l'adresse de l'API change, il faut modifier ces deux fichiers.

## Variables du projet `pharvo-api`

| Variable              | Valeur                                                                                     | Secret |
| --------------------- | ------------------------------------------------------------------------------------------ | ------ |
| `DATABASE_URL`        | URL Supabase du **transaction pooler** (port **6543**), avec le mot de passe               | oui    |
| `DATABASE_SSL_CA_PEM` | Contenu du certificat « Supabase Root 2021 CA » (texte `-----BEGIN…`)                      | non    |
| `DATABASE_POOL_MAX`   | `2`                                                                                        | non    |
| `MFA_ENCRYPTION_KEY`  | La même clé que dans `.env` (sinon la double authentification déjà activée ne marche plus) | oui    |
| `OWNER_MFA`           | Facultatif. `required` : code à 6 chiffres exigé du titulaire (ADR-0033)                   | non    |
| `TZ_DISPLAY`          | `Africa/Dakar`                                                                             | non    |

Ne pas définir `NODE_ENV` dans Vercel. Cette variable sert aussi pendant la construction : avec
`production`, pnpm n'installe pas les outils de build (`tsup`, `nest`) et la construction échoue.
Vercel fixe lui-même `NODE_ENV=production` quand la fonction tourne.

Les valeurs secrètes sont saisies **par le titulaire** dans Vercel (_Settings → Environment
Variables_), en les copiant depuis le fichier local `.local/vercel-variables.txt`. Ce fichier
n'est jamais commité. Elles ne passent ni par la discussion ni par le dépôt.

Pourquoi le port **6543** : une fonction Vercel peut tourner en plusieurs exemplaires. Le
« transaction pooler » de Supabase partage quelques connexions entre tous. Notre code y est
compatible : chaque réglage (`SET LOCAL ROLE`, `set_config(…, true)`, verrous
`pg_advisory_xact_lock`) vit uniquement le temps d'une transaction.

## Projet `pharvo-sn` (site vitrine)

Variable de build : `VITE_BACKOFFICE_URL` = `https://pharvo-backoffice.vercel.app`.
Variables facultatives (sinon, valeurs par défaut du code) :

| Variable                                   | Rôle                                                                      |
| ------------------------------------------ | ------------------------------------------------------------------------- |
| `VITE_CONTACT_EMAIL`, `VITE_CONTACT_PHONE` | Contacts publics de l'équipe PHARVO                                       |
| `VITE_WHATSAPP_URL`                        | Lien WhatsApp Business affiché dans la section Support                    |
| `VITE_WHATSAPP_NUMBER`                     | Numéro au format `221…` : candidature pionnière pré-remplie dans WhatsApp |
| `VITE_SUPPORT_HOURS`                       | Horaires du support, à renseigner une fois l'organisation validée         |
| `VITE_PRICE_TAX_NOTE`                      | Mention fiscale des prix (« HT », « TTC »), une fois confirmée            |

La grille tarifaire est dans `apps/site/src/pricing.ts` (source unique des prix affichés).

## Ordre de mise en place

1. Fusionner les PR dans `main`. Vercel met en ligne la branche `main`.
2. Appliquer les migrations sur Supabase depuis un poste de confiance : `pnpm db:migrate`. Vercel
   n'applique jamais de migration.
3. Créer `pharvo-api`, saisir ses variables, déployer, puis vérifier
   `https://pharvo-api.vercel.app/api/health` (réponse attendue : `"database":"up"`).
4. Créer `pharvo-backoffice` et `pharvo-caisse`. Régler `pharvo-sn` sur `apps/site`.
5. Les PR suivantes reçoivent automatiquement une adresse d'aperçu.

## Limites connues

- Le chargeur de fonctions de Vercel ne sait pas faire `require()` d'un paquet publié
  uniquement en module ES. `@fastify/middie` dépend de `path-to-regexp` 9, qui est dans ce cas.
  `package.json` force donc la version 8.4.2 (même API, format CommonJS) via
  `pnpm.overrides`. Pour vérifier une mise à jour de dépendance, lancer la fonction en local avec
  `node --no-experimental-require-module`.

- Après quelques minutes sans activité, la première requête peut prendre 1 à 2 secondes : la
  fonction se réveille.
- La synchronisation hors ligne de la caisse (sprints suivants) pourra demander un serveur
  toujours allumé. L'API se déplace alors sans changer de code : `pnpm build` puis
  `pnpm start`.
