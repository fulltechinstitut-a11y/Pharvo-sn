# ADR-0017 — Mot de passe provisoire et changement de mot de passe

**Statut** : proposée · **Date** : 2026-12-11 · **Mise en œuvre** : `apps/api/migrations/0016_mot_de_passe_provisoire.sql`, `apps/api/src/identity/users.service.ts` (`createWith`), `apps/api/src/identity/auth.service.ts` (`me`, `changePassword`), `apps/backoffice/src/screens/Password.tsx`, `apps/backoffice/src/session.tsx`

## Contexte

Tous les mots de passe des officines sont choisis par quelqu'un d'autre que la personne qui les
utilise : l'administration PHARVO génère celui du titulaire à la validation de l'inscription
(ADR-0010), le titulaire choisit celui de chaque employé. Le serveur savait changer un mot de
passe (`POST /auth/password`), mais aucun écran du back-office ne le proposait : le titulaire
gardait le mot de passe provisoire transmis par message.

## Décision

- **Marque « provisoire »** : `users.must_change_password`, vrai à la création de tout compte
  (`createWith`, utilisé pour le titulaire comme pour les employés) et pour tous les comptes
  existants au moment de la migration. `GET /auth/me` renvoie `mustChangePassword`.
- **Changement** : `POST /auth/password` (ancien et nouveau mot de passe) remet la marque à faux.
  Règles inchangées (10 caractères, lettres et chiffres) ; le nouveau doit différer de l'ancien.
  Les autres sessions du compte sont fermées ; l'échec est compté comme une tentative de
  connexion et inscrit au journal des accès.
- **Back-office** : après le code à 6 chiffres du titulaire, un compte marqué provisoire voit
  l'écran « Choisissez votre mot de passe » et n'entre qu'après l'avoir remplacé. À tout moment,
  « Changer mon mot de passe » est proposé en bas du menu.

## Conséquences

- Le blocage est fait par le back-office, pas par le serveur : une session ouverte avec un mot de
  passe provisoire peut encore appeler l'API. Le poste de caisse, où l'on entre surtout par PIN,
  n'impose pas le changement.
- Un employé qui oublie son mot de passe ne peut pas encore le faire réinitialiser par le
  titulaire depuis le back-office (à prévoir).
