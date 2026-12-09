# ADR-0004 — Identité, sessions révocables et double authentification

**Statut** : acceptée · **Date** : 2026-12-08 · **Mise en œuvre** : sprint S2 (`apps/api/src/identity`, `apps/api/migrations/0003_identity.sql`)

## Contexte

PRD Epic A et §14 : comptes nominatifs, PIN pour les opérations rapides, MFA obligatoire pour le
titulaire, suspension effective en moins de 60 s, journal des connexions, postes autorisés.

## Décision

- **Comptes** (`users`) : un compte par personne, identifiant unique par officine. Aucune
  suppression : `active → suspended → active`, `disabled` pour un départ. Chaque changement est
  écrit au journal d'opérations (`user.*`) avec auteur et motif.
- **Secrets** : mots de passe et PIN hachés en argon2id (19 Mio, 2 passes). Politique : 10
  caractères minimum avec lettres et chiffres ; PIN de 4 à 6 chiffres, ni répétés ni consécutifs.
- **Postes** (`devices`) : toute connexion présente l'identifiant et le secret d'un poste
  enregistré ; seul le SHA-256 du secret est stocké. Le poste désigne l'officine. Retirer un poste
  révoque ses sessions.
- **Sessions** (`auth_sessions`) : jeton opaque de 256 bits, seule son empreinte est stockée.
  Vérifiée **en base à chaque requête** : une suspension ou une révocation prend effet
  immédiatement. Expiration absolue 12 h, inactivité 30 min.
- **MFA** : TOTP (RFC 6238) obligatoire pour les comptes titulaires. Secret chiffré
  AES-256-GCM (`MFA_ENCRYPTION_KEY`), anti-rejeu par pas de temps strictement croissant. Une
  session de titulaire non vérifiée ne donne accès qu'à l'enrôlement, la vérification et la
  déconnexion, et expire en 5 min.
- **PIN** : réservé aux postes de caisse et refusé aux titulaires.
- **Force brute** : 5 échecs (mot de passe, PIN ou code MFA) verrouillent le compte 15 min.
  Un identifiant inconnu reçoit la même réponse qu'un mauvais mot de passe.
- **Journal des accès** (`access_log`, append-only) : connexions, échecs, MFA, déconnexions,
  révocations, refus d'autorisation.
- **Autorisation** : en S2, les actions d'administration sont réservées au titulaire et
  contrôlées **avant** la validation de la requête, pour qu'un refus soit toujours journalisé.
  La matrice de permissions (S3) remplacera ce contrôle.

## Conséquences

- Une requête authentifiée coûte une lecture de session en base : acceptable au volume d'une
  officine, et c'est ce qui garantit la révocation immédiate.
- Les lectures avant authentification (poste, jeton) passent par la connexion de plateforme.
  En production, ce rôle doit avoir `BYPASSRLS` ; l'API métier ne s'en sert pour rien d'autre.
- La réinitialisation de la MFA d'un titulaire (téléphone perdu) est une procédure de support,
  à définir.

## Complément (2026-12-09) — Ajout d'un appareil avec le compte du titulaire

Recopier l'identifiant (36 caractères) et le secret (43 caractères) d'un poste s'est révélé
bloquant sur téléphone et tablette. Un appareil peut désormais être ajouté depuis l'écran de
première ouverture (`POST /auth/enroll-device`) avec **l'identifiant, le mot de passe et le code
MFA du titulaire**. Garde-fous :

- réservé au titulaire dont la double authentification est active : un mot de passe seul ne fait
  jamais entrer un appareil ;
- le code MFA ne peut pas être rejoué ; les échecs comptent pour le verrouillage du compte et sont
  journalisés (`device.enroll_failure`) ; l'ajout est inscrit au journal (`device.registered`) et
  au journal des accès (`device.enrolled`) ;
- un appareil de back-office ouvre directement la session du titulaire ; un poste de caisse n'ouvre
  aucune session : chaque caissier se connecte ensuite avec son propre identifiant.

Les codes du poste restent possibles pour un poste préparé à l'avance (menu « Postes »).
