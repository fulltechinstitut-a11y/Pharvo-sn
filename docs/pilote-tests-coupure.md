# Pilote de Saint-Louis — protocole des tests de coupure

**But** : vérifier sur le matériel réel de l'officine pilote ce que la CI vérifie en simulation
(S10, ADR-0023 et ADR-0024) : pendant une coupure d'Internet ou de courant, la caisse continue
les ventes simples ; au retour, **aucune vente n'est perdue, aucune n'est comptée deux fois**, et
chaque conflit est tranché par une personne habilitée.

**Durée** : une journée d'ouverture (8 h de coupure Internet simulée) + 1 h de tests de courant.
**Qui** : le titulaire (ou son adjoint habilité « Ventes hors-ligne à résoudre — Valider »), deux
caissiers, une personne qui relève les résultats.

## 1. Préparation (la veille, avec Internet)

| #   | Action                                                                                                                                                             | Fait |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| 1.1 | Deux postes de caisse enregistrés (« Comptoir 1 », « Comptoir 2 »), application ouverte une fois en ligne sur chacun (le poste garde l'application pour la suite). | ☐    |
| 1.2 | Chaque caissier se connecte **en ligne** sur son poste avec son PIN (le poste garde de quoi le reconnaître 7 jours).                                               | ☐    |
| 1.3 | Chaque caissier ouvre sa caisse avec un fonds compté. Noter le fonds.                                                                                              | ☐    |
| 1.4 | Choisir un produit rare : mettre son stock à **3 boîtes** (régularisation). Noter le produit.                                                                      | ☐    |
| 1.5 | Laisser les postes 10 minutes en ligne (catalogue et stock gardés sur le poste).                                                                                   | ☐    |
| 1.6 | Noter le dernier numéro de ticket et imprimer le rapport de journée.                                                                                               | ☐    |

## 2. Coupure d'Internet de 8 heures

Couper la box (ou débrancher le câble / désactiver le Wi-Fi) des deux postes. Le back-office reste
consultable sur un téléphone en 4G si besoin.

| #   | Action                                                                                                      | Attendu                                                   | Résultat |
| --- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | -------- |
| 2.1 | Regarder la barre d'état.                                                                                   | « Hors ligne — les ventes sont gardées sur ce poste… »    | ☐        |
| 2.2 | Vendre normalement toute la journée : espèces, Wave (avec référence), Orange Money, carte, petites remises. | Ticket **provisoire H-n** pour chaque vente.              | ☐        |
| 2.3 | Sur **chaque** poste, vendre 2 boîtes du produit rare (4 au total pour 3 en stock).                         | Les deux postes acceptent (chacun ne voit que son stock). | ☐        |
| 2.4 | Essayer un produit sur ordonnance, une vente à crédit, une remise au-delà du seuil.                         | Refus clair, rien n'est gardé.                            | ☐        |
| 2.5 | Verrouiller puis rouvrir la session avec le PIN ; changer de caissier sur un poste.                         | Ouverture hors-ligne avec le PIN ; 5 codes faux bloquent. | ☐        |
| 2.6 | Tenir une **fiche papier** : n° H-n, montant, moyen de paiement, par poste.                                 | —                                                         | ☐        |

## 3. Coupures de courant (pendant la coupure d'Internet)

| #   | Action                                                                                                                             | Attendu                                                                                              | Résultat |
| --- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------- |
| 3.1 | Juste après une vente (ticket affiché), **débrancher** le poste (ou maintenir le bouton d'arrêt). Rallumer, rouvrir l'application. | L'application s'ouvre sans Internet ; la vente est toujours dans « Ventes hors-ligne » (en attente). | ☐        |
| 3.2 | Pendant la saisie d'un panier (avant « Valider la vente »), couper le courant.                                                     | Le panier est perdu, **aucune vente** n'est enregistrée : la refaire.                                | ☐        |
| 3.3 | Après redémarrage, faire une vente.                                                                                                | Le numéro provisoire continue (pas de H-n en double).                                                | ☐        |

## 4. Retour d'Internet

| #   | Action                                                              | Attendu                                                                                  | Résultat |
| --- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------- |
| 4.1 | Rebrancher la box.                                                  | Les postes se verrouillent : chaque caissier retape son PIN (session en ligne).          | ☐        |
| 4.2 | Ouvrir « Ventes hors-ligne » dans la barre d'état.                  | Les ventes passent à « Confirmée » avec leur n° de ticket, dans l'ordre. Noter la durée. | ☐        |
| 4.3 | **Pendant l'envoi**, couper le courant d'un poste puis le rallumer. | L'envoi reprend ; aucune vente en double.                                                | ☐        |
| 4.4 | Produit rare.                                                       | Une vente au moins est « Conflit à résoudre ».                                           | ☐        |
| 4.5 | Comparer la fiche papier avec la liste du poste.                    | Même nombre de ventes, mêmes montants.                                                   | ☐        |

## 5. Résolution au back-office

| #   | Action                                                                                        | Attendu                                                             | Résultat |
| --- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | -------- |
| 5.1 | Le caissier auteur ouvre « Ventes hors-ligne ».                                               | Il voit la vente mais ne peut pas décider.                          | ☐        |
| 5.2 | Le titulaire ouvre la vente en conflit.                                                       | Manque affiché, caisse d'origine indiquée.                          | ☐        |
| 5.3 | Compter physiquement le produit rare. La boîte a été remise : « Régulariser et enregistrer ». | Vente enregistrée au nom du caissier, stock régularisé (journal).   | ☐        |
| 5.4 | Faire une vente test hors-ligne puis la **rejeter** avec un motif (client remboursé).         | Elle reste « hors-ligne non enregistré » dans la caisse.            | ☐        |
| 5.5 | Sur le poste, attendre 5 minutes.                                                             | La décision apparaît (« Confirmée » ou « Rejetée au back-office »). | ☐        |

## 6. Fermeture et contrôle des comptes

| #   | Action                                         | Attendu                                                                                       | Résultat |
| --- | ---------------------------------------------- | --------------------------------------------------------------------------------------------- | -------- |
| 6.1 | Fermer chaque caisse en comptant à l'aveugle.  | Écart nul, ou égal au montant « hors-ligne non enregistré » de la vente rejetée.              | ☐        |
| 6.2 | Rapport de journée.                            | Ventes = ventes en ligne + ventes hors-ligne confirmées ; aucune vente hors-ligne à résoudre. | ☐        |
| 6.3 | Numéros de ticket.                             | Continus depuis le relevé 1.6, sans trou ni doublon.                                          | ☐        |
| 6.4 | Stock du produit rare et de 3 produits vendus. | Égal au comptage physique.                                                                    | ☐        |

## Critères d'acceptation

- **Zéro vente perdue** : chaque ligne de la fiche papier a un ticket définitif ou une décision.
- **Zéro doublon** : aucun montant compté deux fois (caisse, rapport, stock).
- **Zéro conflit résolu en silence** : chaque conflit a une décision nominative au journal.
- Envoi de la file d'une journée en **moins de 5 minutes** après le retour d'Internet.
- Tout écart constaté est noté (poste, heure, n° H-n, ce qui s'est passé) et remonté avec des
  captures d'écran.

## Ce que la CI vérifie déjà

- `apps/pos/src/offline/Coupure.test.ts` : 150 ventes en 8 h, coupures de courant toutes les 50
  ventes, perte de connexion au milieu de l'envoi, coupure de courant pendant une requête ; ordre
  d'envoi et absence de doublon.
- `apps/api/test/offline-outage.int.test.ts` : 300 ventes sur 2 postes envoyées en même temps,
  10 % de renvois, ruptures croisées sur deux produits rares ; aucune perte, aucun doublon,
  tickets continus, stock jamais négatif, caisses et rapport de journée justes, renvoi complet
  sans effet, vente en ligne dont la réponse est perdue confirmée sans doublon.
