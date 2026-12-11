# ADR-0018 — Annulations, retours et validations en attente

**Statut** : proposée · **Date** : 2026-12-11 · **Mise en œuvre** : `packages/domain/src/reversal.ts`, `packages/domain/src/permissions.ts` (seuil par défaut), `apps/api/migrations/0017_annulations.sql`, `apps/api/src/reversals/`, `apps/api/src/cash/cash.service.ts` (espèces rendues), `apps/api/src/cash/handover.service.ts` (rapport), écrans `apps/backoffice/src/screens/Validations.tsx`, `apps/pos/src/Reversal.tsx`

## Contexte

PRD Epic E : une vente validée n'est jamais supprimée ; elle est compensée par une contre-opération
liée au ticket, motivée, attribuée et validée selon les droits. Un demandeur ne valide jamais sa
propre demande ; une opération en attente n'est jamais comptée comme définitive. Le PRD laisse
seuils, motifs et délais « à valider ».

Décisions de la titulaire (2026-12-11) : commencer par le **socle des validations** branché sur
l'**annulation et le retour de ticket** ; seconde validation **au-delà d'un seuil réglable**
(10 000 F CFA par défaut) ; remboursement **par le même moyen qu'à l'achat** ; délai **réglable,
7 jours par défaut**.

## Décision

- **Socle** : `sensitive_requests` (demande motivée, montant, détail, demandeur, poste, caisse) et
  `sensitive_decisions` (une décision par demande, par une autre personne). L'auto-validation est
  refusée par l'API **et** par un déclencheur en base. Tout est figé (ni modification, ni
  suppression). Le statut se déduit : refusée, validée (contre-opération présente) ou en attente.
- **Demande** (`cancellation:cancel`, au poste, caisse ouverte) : annulation de tout le ticket ou
  retour de lignes et quantités. Motif pris dans la liste de l'officine ; « Autre » impose un
  commentaire. Refusée au-delà du délai, ou si la quantité dépasse ce qui reste (les demandes en
  attente réservent leurs quantités).
- **Seuil** : celui du rôle (`secondApprovalAboveXof`) s'il est fixé, sinon celui de l'officine.
  Sous le seuil, la contre-opération est appliquée aussitôt ; au-delà, la demande attend dans
  « Validations en attente ». Le plafond `maxAmountXof` du rôle s'applique à la demande comme à la
  validation. Le titulaire n'est pas soumis au seuil.
- **Contre-opération** (`sale_reversals`, lignes, remboursements) : le stock revient dans les lots
  d'où il était sorti (mouvement `customer_return`) ; le remboursement est réparti sur les moyens du
  ticket, la dette d'abord, puis espèces, carte, Wave, Orange Money. Les espèces sortent de la
  caisse du demandeur (le fonds théorique les déduit) ; le crédit diminue la dette du client
  (écriture `reversal`) ; Wave, Orange Money et carte sont notés « à rembourser par ce moyen », fait
  hors PHARVO.
- **Rapport de journée** : annulations appliquées par moyen, ventes nettes, nombre de demandes en
  attente (non comptées).
- **Réglages** (`settings:configure`) : délai, seuil par défaut, motifs ; journalisés
  (`settings.reversal.update`).

## Conséquences

- Une validation tardive sort les espèces de la caisse du demandeur : si elle est fermée, la
  validation est refusée et la demande doit être refusée puis refaite.
- Les remboursements Wave, Orange Money et carte ne modifient pas les montants électroniques
  attendus de la session : ils se font hors PHARVO, après coup.
- Un caissier dont le droit « Vente — consulter » est limité à ses ventes ne retrouve que ses
  propres tickets.
- Restent à brancher sur ce socle : remises exceptionnelles, changement de prix, entrées / sorties
  de caisse, correction de moyen de paiement, régularisation de stock.
