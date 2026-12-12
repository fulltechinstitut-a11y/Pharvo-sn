# ADR-0021 — Correction du moyen de paiement

**Statut** : proposée · **Date** : 2026-12-12 · **Mise en œuvre** : `packages/domain/src/payment-corrections.ts`, `apps/api/migrations/0020_correction_paiement.sql`, `apps/api/src/payment-corrections/`, écrans `apps/pos/src/PaymentCorrection.tsx`, `apps/backoffice/src/screens/PaymentCorrections.tsx`

## Contexte

PRD Epic E : la correction de moyen de paiement est une opération sensible (permission dédiée,
motif obligatoire, double validation possible). Cas typique : un ticket enregistré en espèces
alors que le client a payé par Wave ; sans correction, la caisse affiche un faux manque et le
rapprochement Wave un faux surplus.

Décisions de la titulaire (2026-12-12) : correction **seulement pour un ticket de la caisse encore
ouverte** ; **validation sur place** (identifiant + PIN d'une autre personne) **quand les espèces
baissent**, quel que soit le montant ; dans l'autre sens, motif seul ; **crédit exclu** ;
**permission dédiée**.

## Décision

- **Le paiement d'origine reste figé.** Une correction est une ligne de
  `sale_payment_corrections` qui déplace un montant d'un moyen vers un autre. La vue
  `sale_payments_effective` (paiement d'origine + corrections, RLS de l'appelant) remplace
  `sale_payments` dans toutes les lectures : totaux de session, rapprochement électronique,
  rapport de journée, détail du ticket, plan de remboursement d'une annulation.
- **Périmètre** : ticket de la session de caisse ouverte de la personne, sur ce poste ; ni ticket
  annulé, remboursé ou avec une demande en cours ; ni part à crédit (on passe par l'annulation ou
  le remboursement de crédit). Montant au plus égal à ce que le ticket compte dans le moyen
  d'origine ; référence obligatoire vers Wave / Orange Money ; motif de la liste réglable.
- **Validation** : espèces → Wave, Orange Money ou carte : l'API répond
  `payment_correction_approval_required` ; une **autre** personne habilitée
  (`payment_correction:validate`, dans son plafond) valide au poste. Jamais l'auteur (contrainte en
  base). Le titulaire n'y est pas soumis. Les espèces attendues ne peuvent pas devenir négatives.
- **Permission** `payment_correction` : Créer pour corriger, Valider pour valider, Consulter pour
  tout voir. Modèles : caissier (Créer), pharmacien et responsable de shift (Consulter, Créer ;
  Valider sur délégation).
- **Traçabilité** : opération `sale.payment_corrected` liée au ticket (motif, moyens, validateur) ;
  table figée ; réglages journalisés (`settings.payment_corrections.update`).

## Conséquences

- Une session fermée ou passée ne change jamais : une erreur découverte après la fermeture reste
  un écart, traité comme tel (ADR-0014).
- Les rôles des officines déjà inscrites ne reçoivent pas la nouvelle permission d'eux-mêmes.
- Reste à brancher pour finir le S9 : la régularisation de stock.
