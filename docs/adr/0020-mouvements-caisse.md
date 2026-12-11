# ADR-0020 — Entrées, sorties et dépôts de caisse

**Statut** : proposée · **Date** : 2026-12-11 · **Mise en œuvre** : `packages/domain/src/cash-movements.ts`, `apps/api/migrations/0019_mouvements_caisse.sql`, `apps/api/src/cash/cash-movements.service.ts`, `apps/api/src/cash/cash.service.ts` (fonds théorique), écrans `apps/pos/src/CashMovement.tsx`, `apps/backoffice/src/screens/CashMovements.tsx`

## Contexte

PRD Epic E : la sortie / entrée de caisse est une opération sensible, avec permission dédiée,
motif obligatoire et double validation possible. La formule du fonds théorique (ADR-0011)
prévoyait déjà les entrées et sorties autorisées et les dépôts ; ils valaient zéro.

Décisions de la titulaire (2026-12-11) : trois types — **entrée**, **sortie**, **dépôt** (au coffre
ou à la banque, compté à part) ; au-delà de **5 000 F** (réglable par l'officine et par rôle), une
sortie ou un dépôt est **validé sur place** par une autre personne habilitée (identifiant + PIN) ;
une entrée n'a jamais de seconde validation ; **permission dédiée** « Entrées / sorties de caisse ».

## Décision

- **Permission** `cash_movement` : Créer pour faire un mouvement, Valider pour valider ceux des
  autres, Consulter pour les voir tous. Modèles : caissier (Créer), pharmacien et responsable de
  shift (Consulter, Créer ; Valider sur délégation). Le plafond `maxAmountXof` du rôle s'applique.
- **Mouvement** : dans la session de caisse ouverte de son auteur, sur son poste ; motif pris dans
  la liste réglable du type (« Autre » impose un commentaire) ; identifiant choisi par le poste (un
  renvoi ne crée pas de doublon). Une sortie ou un dépôt ne peut pas dépasser les espèces attendues.
- **Seconde validation** : sortie ou dépôt au-delà du seuil (celui du rôle, sinon celui de
  l'officine). L'API répond `cash_movement_approval_required` ; le poste demande l'identifiant et
  le code d'une **autre** personne habilitée (`cash_movement:validate`, dans son plafond).
  L'argent ne sort qu'après. Jamais l'auteur lui-même (contrainte en base). Le titulaire n'est
  pas soumis au seuil. Pourquoi pas les entrées : une fausse entrée crée un manque au comptage,
  elle ne le cache pas.
- **Fonds théorique** : fonds initial + ventes espèces + remboursements de crédit en espèces +
  entrées − remboursements en espèces − sorties − dépôts. Les mouvements apparaissent dans le
  résumé de caisse du poste, les sessions du back-office et le rapport de journée.
- **Traçabilité** : opération `cash.movement` au journal (montant signé, motif, validateur) ;
  `cash_movements` figée ; réglages journalisés (`settings.cash_movements.update`).

## Conséquences

- Pas de file « Validations en attente » pour les mouvements : la validation est immédiate, au
  poste. Un bon de sortie imprimable pourra s'ajouter.
- Les rôles des officines déjà inscrites ne reçoivent pas la nouvelle permission d'eux-mêmes : le
  titulaire l'ajoute dans « Rôles et permissions ».
- Restent à brancher : correction de moyen de paiement, régularisation de stock.
