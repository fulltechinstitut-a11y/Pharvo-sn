# ADR-0034 — Ouvrir et fermer sa caisse depuis le back-office

**Statut** : proposée · **Date** : 2026-12-28 · **Complète** : ADR-0011, ADR-0014

## Contexte

Le back-office montrait les caisses sans permettre de les ouvrir ni de les fermer, et les écarts
avaient leur propre menu. L'exploitant demande une seule page, la plus simple possible.

## Décision

- **Une page.** « Caisses et sessions » réunit : ma caisse (ouvrir, fermer), les sessions ouvertes,
  les écarts à expliquer ou à clôturer, l'historique et les réglages. Le menu « Écarts de caisse »
  disparaît.
- **Ouverture.** Depuis un appareil de type back-office, la personne choisit le poste de caisse où
  elle va vendre (`deviceId`) ; la session est rattachée à ce poste. La règle « une vente exige une
  session de son auteur sur le même poste » ne change pas.
- **Fermeture.** La personne responsable ferme sa session sur son poste ou depuis le back-office.
  Un autre poste de caisse reste refusé. On ne ferme pas la caisse d'une autre personne.
- **Entrées, sorties, dépôts.** Possibles depuis le back-office dans sa propre session, avec les
  mêmes motifs, plafonds et seconde validation (ADR-0020).
- **Passation.** Possible depuis le back-office, les deux personnes présentes : le sortant compte,
  l'entrant s'identifie et recompte (ADR-0013). La nouvelle session reste rattachée au poste de
  caisse, où l'entrant continue à vendre ; ses droits sont contrôlés pour ce poste.
- **Trace.** Le journal garde l'appareil qui a fait l'opération, et le poste visé (`forDeviceId`).
- **Droits.** Inchangés : `cash_session:create` pour sa caisse, `cash_session:validate` pour
  clôturer un écart, jamais par une personne concernée (sauf le titulaire).

## Conséquences

- Des ventes hors-ligne non envoyées au moment d'une fermeture depuis le back-office suivent le
  circuit existant « Ventes hors-ligne » ; l'écran prévient avant de fermer.
- Vendre, encaisser un crédit, annuler un ticket et corriger un paiement restent sur le poste.
