# ADR-0019 — Remises exceptionnelles et changements de prix

**Statut** : proposée · **Date** : 2026-12-11 · **Mise en œuvre** : `packages/domain/src/pricing.ts`, `apps/api/migrations/0018_remises_prix.sql`, `apps/api/src/pricing/`, `apps/api/src/sales/sales.service.ts` (remise), `apps/api/src/catalog/catalog.service.ts` (prix), `apps/api/src/reversals/reversals.service.ts` (retour d'un ticket remisé), écrans `apps/pos/src/Sale.tsx`, `apps/backoffice/src/screens/Pricing.tsx`, `apps/backoffice/src/screens/Validations.tsx`

## Contexte

PRD Epic E et B-04 : la remise exceptionnelle et le changement de prix exigent une permission
dédiée et un motif ; une double validation est possible. Une remise au-dessus du seuil reste « en
attente » tant qu'un second validateur habilité ne l'a pas approuvée. Le chiffre d'affaires net
déduit les remises ; l'historique des prix est consultable.

Décisions de la titulaire (2026-12-11) : remise **sur le total du ticket, en % ou en F CFA**, motif
pris dans une **liste réglable** ; seconde validation **au-delà de 1 000 F ou de 10 % du ticket**
(réglables), donnée **sur place** par une autre personne habilitée (identifiant + PIN, comme
l'ordonnance). Changement de prix : **motif obligatoire** ; au-delà de **10 % de variation**
(réglable), il attend la validation d'une autre personne dans « Validations en attente » et
**l'ancien prix reste en vigueur** jusque-là ; **historique des prix** par produit.

## Décision

- **Remise** (`discount_price:cancel` — « demander » — ou `discount_price:validate`) : portée par
  la vente. `sales.total_xof` reste le **net payé** (les paiements le couvrent exactement, le
  fonds théorique et les rapports restent justes) ; `sale_discounts` garde le brut, la remise, le
  motif, l'auteur et le validateur. Le plafond `maxAmountXof` du rôle s'applique à la remise.
- **Seuil** : seconde validation si la remise dépasse le seuil en F CFA (celui du rôle, sinon
  celui de l'officine) **ou** le pourcentage de l'officine. Le client étant au comptoir, la vente
  n'est pas mise en file : l'API répond `discount_approval_required` et le poste demande
  l'identifiant et le code d'une **autre** personne habilitée (`discount_price:validate`, dans son
  plafond). Le vendeur ne valide jamais sa propre remise, même s'il en a le droit (contrainte en
  base). Le titulaire n'est pas soumis au seuil.
- **Retour d'un ticket remisé** : remboursé au prorata du net payé, arrondi au franc inférieur ;
  le retour qui solde le ticket rend exactement ce qui reste.
- **Changement de prix** (`discount_price:validate`, au catalogue) : le motif de la modification
  est obligatoire. Sous le seuil de variation, ou pour le titulaire, le prix change aussitôt.
  Au-delà, une demande `price_change` est créée sur le socle des validations (ADR-0018) : les
  autres champs de la fiche sont enregistrés, le prix reste l'ancien. Une seule demande en
  attente par produit. La validation par une autre personne applique le prix, sauf si le prix a
  changé entre-temps (il faut alors refuser).
- **Historique des prix** : `product_price_changes` (ancien, nouveau, motif, demandeur,
  validateur), figé, affiché sur la fiche produit avec la demande en attente.
- **Rapport de journée** : remises accordées (nombre, montant) ; les ventes en sont déjà nettes.
- **Réglages** (`settings:configure`) : seuils de remise (F CFA et %), motifs, seuil de variation
  de prix ; journalisés (`settings.pricing.update`).

## Conséquences

- Pas de remise par ligne pour l'instant ; elle pourra s'ajouter sans changer le modèle (la remise
  du ticket reste une ligne de `sale_discounts`).
- Un prix en attente n'est jamais appliqué en caisse : le poste vend à l'ancien prix.
- Restent à brancher sur le socle : entrées / sorties de caisse, correction de moyen de paiement,
  régularisation de stock.
