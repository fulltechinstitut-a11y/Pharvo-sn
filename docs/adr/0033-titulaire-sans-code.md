# ADR-0033 — Titulaire : e-mail et mot de passe, sans code à 6 chiffres

**Statut** : proposée · **Date** : 2026-12-28 · **Remplace en partie** : ADR-0004 (MFA obligatoire du titulaire), ADR-0032 (code sur un nouvel appareil) · **Mise en œuvre** : `apps/api/src/identity/{auth.types,auth.service,account.service}.ts`, `apps/backoffice/src/screens/Auth.tsx`, `apps/pos/src/screens.tsx`

## Contexte

Le PRD (§14) demandait une double authentification pour le gérant. L'exploitant de PHARVO la juge
trop lourde pour les officines et demande une connexion par e-mail et mot de passe seulement.

## Décision

- Le titulaire se connecte avec son e-mail et son mot de passe, au back-office comme à la caisse.
  Un nouvel appareil est ajouté tout seul à la liste « Postes » lors de sa première connexion.
- Les titulaires qui avaient activé le code n'en ont plus besoin ; leur réglage est conservé.
- `OWNER_MFA=required` sur l'API rétablit l'ancien fonctionnement, sans changer le code.
- L'espace d'administration PHARVO garde toujours sa double authentification.
- La connexion du titulaire n'est toujours pas possible hors-ligne à la caisse.

## Conséquences

- Qui connaît le mot de passe du titulaire, ou accède à sa boîte e-mail, entre dans l'officine
  depuis n'importe quel appareil. Restent : blocage après cinq erreurs, journal des accès, retrait
  d'un appareil, fermeture des sessions quand le mot de passe est remplacé.
