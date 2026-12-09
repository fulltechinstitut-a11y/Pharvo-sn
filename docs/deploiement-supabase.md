# Mettre la base PHARVO sur Supabase

Ce guide crée la base de données de PHARVO sur Supabase. Supabase y sert uniquement
d'hébergeur PostgreSQL (voir [ADR 0006](adr/0006-hebergement-base-supabase.md)).
Comptez une quinzaine de minutes.

> Le mot de passe de la base et la chaîne de connexion sont des secrets : ne les envoyez ni
> par message, ni par e-mail, ni dans un ticket. Ils vont uniquement dans le fichier `.env`,
> qui n'est jamais commité.

## 1. Créer le projet

1. Connectez-vous sur [supabase.com](https://supabase.com) et cliquez sur **New project**.
2. Renseignez :
   - **Name** : `pharvo-dev` (puis `pharvo-pilote` pour le pilote) ;
   - **Database password** : cliquez sur **Generate a password**, puis enregistrez-le dans votre
     gestionnaire de mots de passe ;
   - **Region** : **Europe — Paris (eu-west-3)** de préférence, sinon une autre région européenne (Francfort…) ;
3. Dans les options de sécurité du formulaire, **décochez « Enable Data API »** si l'option est
   proposée. Cliquez sur **Create new project** et attendez la fin de la création.

## 2. Désactiver l'API REST de Supabase

PHARVO n'en a pas besoin : toutes les données passent par notre serveur.

- **Project Settings → Data API** : désactivez l'API (« Enable Data API » sur off), puis
  enregistrez.

La migration `0005` retire de toute façon les droits de cette API sur nos tables : c'est une
double protection.

## 3. Récupérer la connexion

1. Cliquez sur **Connect** (en haut du projet), onglet **Connection string**, type **URI**.
2. Choisissez **Session pooler** (et non « Direct connection », réservée à IPv6). L'adresse
   ressemble à :
   `postgresql://postgres.<ref>:[YOUR-PASSWORD]@aws-<n>-<region>.pooler.supabase.com:5432/postgres`
3. **Project Settings → Database → SSL Configuration** : cliquez sur **Download certificate**.
   Enregistrez le fichier dans le dossier du projet, sous `.local/supabase-ca.crt` (ce dossier
   n'est jamais commité).

## 4. Renseigner `.env`

Dans le fichier `.env` à la racine du projet, remplacez la ligne `DATABASE_URL` et ajoutez
`DATABASE_SSL_CA` :

```
DATABASE_URL=postgresql://postgres.<ref>:<mot-de-passe>@aws-<n>-<region>.pooler.supabase.com:5432/postgres
DATABASE_SSL_CA=C:/Users/<vous>/Claude Code/pharvo plus/.local/supabase-ca.crt
```

`DATABASE_SSL_CA` doit être le chemin complet du certificat (avec des `/`).

Remplacez `[YOUR-PASSWORD]` par le mot de passe de l'étape 1, sans les crochets. Si le mot de
passe contient des caractères spéciaux (`@`, `:`, `/`, `#`…), encodez-les (`@` devient `%40`).

Conservez l'ancienne ligne en commentaire (`# DATABASE_URL=postgres://pharvo:pharvo@localhost…`)
pour revenir à la base locale.

## 5. Créer les tables

```powershell
pnpm db:migrate
```

Les cinq migrations doivent s'afficher avec ✔, puis « Migrations à jour. ».

## 6. Créer votre officine

```powershell
pnpm --filter @pharvo/api tenant:bootstrap --name "Pharmacie de démonstration" --owner-name "Votre nom" --owner-login titulaire
```

Les identifiants affichés ne le sont qu'une fois : notez-les en lieu sûr.

## 7. Vérifier

Relancez l'API (`pnpm --filter @pharvo/api dev`) puis ouvrez http://localhost:3000/health :
`"database": "up"` confirme la connexion à Supabase.

## Avant le pilote

- Passer sur une offre payante : l'offre gratuite se met en pause après une semaine
  d'inactivité et n'offre pas de sauvegardes suffisantes.
- Faire valider l'hébergement hors du Sénégal par le juriste (loi 2008-12, CDP).
- Créer un projet distinct pour le pilote, avec son propre mot de passe.
