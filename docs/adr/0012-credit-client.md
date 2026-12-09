# ADR-0012 — Crédit client : fiches, plafonds, ventes à crédit et remboursements

**Statut** : proposée · **Date** : 2026-12-09 · **Mise en œuvre** : `packages/domain/src/credit.ts`, `apps/api/migrations/0011_credit_client.sql`, `apps/api/src/customers/`, `apps/api/src/sales/sales.service.ts`, écrans `apps/pos/src/Customers.tsx` et `apps/backoffice/src/screens/Customers.tsx`

## Contexte

Beaucoup d'officines vendent à crédit à des clients habitués (PRD D-03). Sans outil, la dette est
notée sur un cahier : pas de plafond, pas de suivi des retards, et les remboursements en espèces
n'apparaissent pas dans la caisse. Le tiers payant (IPM, assurances, mutuelles) suivra (S6b-2) en
s'appuyant sur la même idée de créance.

Décision de la titulaire (2026-12-09) : tout est réglable au back-office, sans chiffres imposés
à l'avance ; on commence par le crédit client.

## Décision

- **Fiche client** : nom, téléphone, adresse et pièce d'identité facultatives. Une fiche ne se
  supprime pas ; toute modification est une opération du journal (avant / après).
- **Plafond par client**, fixé par le titulaire ou une personne ayant `customers:configure`, avec
  un motif. Un nouveau client reçoit le **plafond proposé** des réglages (0 F par défaut : pas de
  crédit sans validation).
- **Vente** : nouveau moyen de paiement « Crédit client », combinable avec les autres. Une part à
  crédit exige un client identifié et le droit `customers:create`. Si le solde dépasserait le
  plafond, la vente est refusée (`credit_approval_required`) sauf si l'auteur a
  `customers:validate`, ou si un pharmacien habilité co-signe avec son identifiant et son code
  (comme pour l'ordonnance). Son nom est enregistré sur la vente et imprimé sur le ticket. La
  fiche client est verrouillée pendant la vente : deux ventes simultanées ne dépassent pas
  ensemble le plafond.
- **Remboursement** : encaissé à une caisse ouverte (espèces, Wave, Orange Money, carte ;
  référence obligatoire pour Wave et Orange Money), jamais plus que la dette, sans doublon
  (identifiant choisi par le poste). Les remboursements en espèces entrent dans les espèces
  attendues de la session.
- **Compte client** : écritures figées (vente à crédit, remboursement), chacune liée à une
  opération du journal et à une session de caisse. Le solde n'est jamais stocké : il est
  recalculé. Les remboursements soldent d'abord les dettes les plus anciennes ; une dette non
  soldée depuis plus que le **délai de retard** (30 jours par défaut, réglable) signale le client
  « en retard ».
- **Droits** : nouveau module « Clients et crédit ». Caissier et responsable de shift : consulter
  et créer (fiches, ventes à crédit, remboursements). Pharmacien : en plus valider les
  dépassements ; le plafond lui est délégable. Réglages : `settings:configure`.

## Conséquences

- Les rôles déjà créés à partir des anciens modèles ne reçoivent pas automatiquement les droits
  « Clients et crédit » : le titulaire les ajoute dans « Rôles et permissions ».
- Pas encore : photo de pièce d'identité, relances par SMS, annulation d'une vente à crédit
  (avec les annulations, S9), tiers payant (S6b-2).
