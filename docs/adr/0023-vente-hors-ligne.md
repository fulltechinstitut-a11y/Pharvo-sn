# ADR-0023 — Vente hors-ligne et synchronisation (1er lot du S10)

**Statut** : proposée · **Date** : 2026-12-12 · **Mise en œuvre** : `packages/domain/src/offline.ts`, `apps/api/migrations/0022_vente_hors_ligne.sql`, `apps/api/src/sales/offline-sync.*`, `apps/pos/src/offline/`, `apps/pos/public/sw.js`

## Contexte

PRD Epic H : le poste de caisse continue les opérations essentielles pendant une coupure
Internet (cible : 8 h sans perte ni doublon). Statuts visibles par opération (local, envoyé,
confirmé, rejeté, conflit) ; un renvoi ne crée jamais de doublon ; un conflit (dernier article
vendu sur deux postes) n'est jamais résolu en silence ; un poste hors ligne affiche qu'il n'a pas
forcément les données récentes des autres postes.

Décisions de la titulaire (2026-12-12) : commencer par le **socle de la vente hors-ligne** ;
la file est **envoyée par le poste, au nom du caissier** ; **ventes simples seulement**
hors-ligne ; **conflit gardé côté serveur** pour une décision humaine au back-office (2e lot).

## Décision

- **Application disponible sans Internet** : service worker (`sw.js`) — page en réseau d'abord
  puis copie gardée, fichiers `/assets` gardés, `/api` jamais mis en cache. Le choix PWA / coquille
  desktop reste à confirmer sur le matériel pilote.
- **Données locales** (IndexedDB, survit à une coupure de courant) : catalogue actif avec prix,
  codes-barres et stock vendable (rechargé toutes les 10 min en ligne), droits, réglages, caisse
  ouverte de chaque personne. Hors-ligne, le stock local baisse à chaque vente.
- **Connexion hors-ligne** : après chaque connexion réussie en ligne, le poste garde une
  empreinte PBKDF2 (sel aléatoire, 150 000 itérations) du PIN, jamais le PIN. Valable 7 jours,
  5 essais faux au plus. Pas pour un compte à double authentification. Au retour d'Internet,
  le poste se verrouille et la personne se reconnecte en ligne.
- **Ventes hors-ligne** : seulement dans une caisse déjà ouverte sur ce poste ; espèces, Wave,
  Orange Money, carte, remise sous le seuil. Refus clair : ordonnance, crédit, remise au-delà du
  seuil (ces validations sont vérifiées par le serveur). La vente est écrite sur le disque
  **avant** l'affichage du ticket, qui est **provisoire** (H-n) ; le numéro définitif vient du
  serveur. Une coupure pendant l'envoi d'une vente en ligne bascule sur la même file, avec le même
  identifiant.
- **Envoi** : `POST /api/sync/sales`, authentifié par le poste (en-têtes `x-pharvo-device`,
  `x-pharvo-device-secret`, poste de caisse actif), au nom de la personne qui a vendu. Le serveur
  vérifie que le compte est actif, a le droit de vendre et a sa caisse ouverte sur ce poste, puis
  enregistre la vente comme au comptoir, avec son heure locale (`sales.offline_at`, `local_ts`
  au journal). Le prix encaissé au comptoir fait foi s'il a changé depuis. Envoi dans l'ordre des
  ventes, automatique au retour d'Internet et toutes les 30 s.
- **Idempotence** : même identifiant = même réponse (vente confirmée, conflit ou rejet).
- **Conflit / rejet** : stock insuffisant → `conflict` ; autre refus (droit retiré, compte
  désactivé, ordonnance, caisse fermée…) → `rejected`. Gardés dans `offline_sale_issues` (figée),
  affichés au poste avec leur message. Une panne du serveur laisse la vente en attente.

## Conséquences

- Les ventes en attente sont affichées au poste, **hors des totaux** de la caisse jusqu'à leur
  confirmation.
- Une empreinte de PIN à 4 chiffres reste devinable par qui a le poste en main : elle ne donne
  que le droit de vendre sur ce poste, sous le nom de la personne, contrôlé à l'envoi.
- **2e lot** : résolution au back-office (ADR-0024). **3e lot** : tests automatiques de coupure
  (`apps/pos/src/offline/Coupure.test.ts`, `apps/api/test/offline-outage.int.test.ts`) et
  protocole du pilote ([docs/pilote-tests-coupure.md](../pilote-tests-coupure.md)). Les ventes
  enregistrées sur le poste passent l'une après l'autre, pour qu'un numéro provisoire ne soit
  jamais donné deux fois.
