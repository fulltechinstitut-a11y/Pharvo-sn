# ADR-0022 — Régularisation de stock et casse avec seconde validation

**Statut** : proposée · **Date** : 2026-12-12 · **Mise en œuvre** : `packages/domain/src/stock-adjustments.ts`, `apps/api/migrations/0021_regularisation_stock.sql`, `apps/api/src/catalog/stock-adjustments.service.ts`, écrans `apps/backoffice/src/screens/StockAdjustments.tsx` et mouvement de stock du catalogue

## Contexte

PRD Epic E et F : le stock affiché est dérivé des mouvements typés ; toute correction passe par
une régularisation tracée, jamais par la saisie d'un solde (déjà le cas depuis le S4, ADR-0008).
La régularisation est une opération sensible : habilitée, motivée, double validation possible.
Jusqu'ici, « Stock — Valider » régularisait seul, sans seuil.

Décisions de la titulaire (2026-12-12) : seconde validation **dans « Validations en attente »**
(opération faite au back-office, sans urgence) ; **au-delà de 10 000 F** en valeur (quantité ×
prix de vente, réglable) ; **la casse suit la même règle** ; **« Stock — Créer » peut demander**
une régularisation.

## Décision

- **Mouvements concernés** : régularisation et casse. Le retrait d'un lot périmé reste direct
  (la date se vérifie) ; ouverture, réception, vente et retours suivent leurs propres règles.
- **Valeur** : somme des quantités (dans un sens ou dans l'autre) × prix de vente actuel.
- **Seul, sans validation** : le titulaire ; une régularisation par une personne avec
  « Stock — Valider » sous le seuil ; une casse par une personne avec « Stock — Créer » sous le
  seuil. Le seuil propre au rôle l'emporte sur celui de l'officine (comme les autres seuils).
- **Sinon, demande** (`sensitive_requests`, type `stock_adjustment`, opération
  `stock.adjustment.request`) : les contrôles (motif, sens, lot périmé, stock suffisant) sont
  faits à la demande, **le stock ne bouge pas**. Une **autre** personne avec « Stock — Valider »
  (dans son plafond) valide ou refuse (refus motivé). À la validation, les contrôles sont refaits
  sur le stock du moment ; le mouvement est écrit au nom du demandeur, l'opération porte le
  validateur. Auto-validation interdite en base (socle ADR-0018).
- **Réglage** : `tenant_settings.stock_adjustment_settings` (`aboveXof`), journalisé
  (`settings.stock_adjustments.update`).

## Conséquences

- Un réceptionnaire peut signaler un écart sans pouvoir corriger seul le stock.
- Une casse importante n'est plus enregistrée seule : elle attend la validation.
- L'inventaire (S12) réutilisera ce socle pour ses écarts.
- Le S9 (opérations sensibles) est complet.
