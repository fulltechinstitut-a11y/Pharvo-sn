# Recette du MVP — correspondance PRD §18 ↔ tests

Le PRD n'accepte le MVP que si les six familles de tests passent sur le matériel pilote. Ce
tableau relie chaque scénario à ce qui le vérifie :

- **CI** : un test automatique, rejoué à chaque modification, contre une vraie base PostgreSQL.
- **Pilote** : un protocole à dérouler à l'officine ([pilote-tests-coupure.md](pilote-tests-coupure.md)).

Mesure contre l'API en ligne, seulement à la demande de la titulaire et sur une officine de
démonstration (lecture seule) :

```powershell
$env:LOAD_API_URL = "https://pharvo-api.vercel.app/api"
$env:LOAD_TOKEN = "<jeton de l'officine de démonstration>"
pnpm --filter @pharvo/api load:test
```

## Fonctionnels

| Scénario                                    | Vérifié par                  |
| ------------------------------------------- | ---------------------------- |
| Vente multi-paiement                        | CI — `sales.int.test.ts`     |
| Passation avec écart                        | CI — `handover.int.test.ts`  |
| Annulation avec validation                  | CI — `reversals.int.test.ts` |
| Réception avec lots                         | CI — `reception.int.test.ts` |
| Inventaire, gel de zone, écarts motivés     | CI — `inventory.int.test.ts` |
| Tout chiffre du tableau de bord détaillable | CI — `dashboard.int.test.ts` |

## Fraude et contournement

| Scénario                                   | Vérifié par                                                                                                                                                                       |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Appel d'API sans permission                | CI — `recette.int.test.ts` : refus 403, chaque refus au journal des accès                                                                                                         |
| Auto-validation                            | CI — `recette.int.test.ts` (régularisation), `reversals`, `inventory`, `offline-sync`                                                                                             |
| Tentative de modifier un solde             | CI — `recette.int.test.ts` : la base refuse toute réécriture du journal, des mouvements, ventes, paiements, fonds, crédits, comptages ; prix et paiement forcés refusés par l'API |
| Jeton falsifié, poste d'une autre officine | CI — `recette.int.test.ts`                                                                                                                                                        |
| Accès à une autre officine                 | CI — `recette.int.test.ts` (lecture et écriture), `permissions.int.test.ts`                                                                                                       |

## Concurrence multi-postes

| Scénario                                       | Vérifié par                                                  |
| ---------------------------------------------- | ------------------------------------------------------------ |
| Dernier article vendu sur deux postes          | CI — `recette.int.test.ts` : une seule vente, l'autre en 409 |
| Deux sessions simultanées sur la même caisse   | CI — `recette.int.test.ts` : une seule s'ouvre               |
| Même vente envoyée plusieurs fois en parallèle | CI — `recette.int.test.ts` : une seule vente, un seul ticket |
| Même demande validée par deux personnes        | CI — `recette.int.test.ts` : appliquée une fois              |

## Coupure réseau

| Scénario                    | Vérifié par                                                   |
| --------------------------- | ------------------------------------------------------------- |
| 8 h hors-ligne, deux postes | CI — `offline-outage.int.test.ts` ; Pilote §2                 |
| Renvois multiples           | CI — `offline-outage.int.test.ts`, `offline-sync.int.test.ts` |
| Reconnexion intermittente   | CI — `apps/pos/src/offline/Coupure.test.ts` ; Pilote §4       |

## Panne électrique

| Scénario                            | Vérifié par                                                                                            |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Coupure pendant une vente (serveur) | CI — `recette.int.test.ts` : rien d'enregistré, le renvoi passe une seule fois                         |
| Coupure pendant une vente (poste)   | CI — `apps/pos/src/offline/Coupure.test.ts`, `offline-outage.int.test.ts` (réponse perdue) ; Pilote §3 |
| Redémarrage du poste                | CI — `apps/pos/src/offline/Coupure.test.ts` ; Pilote §3                                                |
| Redémarrage du serveur              | CI — `recette.int.test.ts` : sessions, ventes, journal intacts                                         |

## Charge

| Scénario                                | Vérifié par                                                                          |
| --------------------------------------- | ------------------------------------------------------------------------------------ |
| 10 postes qui vendent en parallèle      | CI — `recette.int.test.ts` : ni erreur, ni doublon, stock juste ; latences affichées |
| Recherche et scan < 1 s, 5 000 produits | CI — `recette.int.test.ts` ; en ligne — `load:test`                                  |

## Restauration

| Scénario                                      | Vérifié par                                                                                                                                          |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Restauration complète d'une officine en < 4 h | CI : `test/backup.int.test.ts` (export, effacement, restauration à l'identique, durée) + exercice chronométré, [exploitation.md §5](exploitation.md) |
