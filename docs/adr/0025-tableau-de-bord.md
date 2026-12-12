# ADR-0025 — Tableau de bord gérant et détail en trois clics (1er lot du S11)

**Statut** : proposée · **Date** : 2026-12-12 · **Mise en œuvre** : `packages/domain/src/dashboard.ts`, `apps/api/src/dashboard/*`, `apps/backoffice/src/screens/Dashboard.tsx`

## Contexte

Le PRD (Epic G) demande un tableau de bord gérant de 9 indicateurs. Chaque chiffre doit afficher
sa formule, sa période, sa source et son heure d'actualisation. Il doit s'ouvrir en trois clics :
le total, puis la liste des opérations, puis le détail d'une opération (auteur, terminal, heure,
historique). Un chiffre ne doit jamais paraître définitif s'il dépend d'opérations non confirmées.

Décisions de la titulaire (2026-12-12) :

- **Découpage :** le S11 se fait en trois lots, tableau de bord d'abord, puis investigation
  (recherche, filtres, historique), puis exports PDF, Excel et CSV.
- **Période par défaut :** la **journée de caisse en cours** (ADR-0016). On peut aussi choisir
  une autre journée, les 7 journées qui finissent par celle-ci, ou le mois.
- **Mise à jour :** **automatique toutes les minutes** tant que l'écran est ouvert. L'heure
  d'actualisation est affichée et un bouton « Actualiser » recharge à la demande.

## Décision

### Calcul

Chaque chiffre est **recalculé à la lecture** depuis les tables de l'officine. Aucun total n'est
stocké : il n'y a donc pas de cache à invalider, et un chiffre ne peut pas diverger de ses
opérations.

| Indicateur         | Calcul                                                                                                                        |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| CA net             | Ventes moins annulations et retours. Les ventes sont déjà nettes des remises, que l'on affiche pour information.              |
| Encaissements      | `sale_payments_effective` (corrections comprises), plus la part à crédit et les remboursements de crédit reçus.               |
| Solde théorique    | Fonds théorique de chaque session de la période, calculé par le même code que l'écran Caisse.                                 |
| Écarts de caisse   | Écarts enregistrés aux fermetures et passations de la période : manquants et excédents.                                       |
| Opérations         | Nombre et montant des ventes, annulations, retours et remises ; nombre de mouvements de caisse et de corrections de paiement. |
| Ruptures           | État actuel des produits actifs à zéro ou sous le minimum, hors lots périmés.                                                 |
| Péremptions        | État actuel des lots en stock déjà périmés ou sous le seuil d'alerte (90 jours).                                              |
| Anomalies ouvertes | Toutes dates : écarts de caisse non résolus, ventes hors-ligne sans décision, demandes de validation en attente.              |
| Activité           | Ventes découpées par shift (ADR-0016) et cumulées sur la période, avec leurs auteurs.                                         |

### Badge « non définitif »

Le badge porte ses raisons. Un chiffre d'argent n'est pas définitif quand l'une de ces
conditions est vraie :

- la période n'est pas terminée ;
- une vente hors-ligne de la période attend une décision (ADR-0024) ;
- une annulation ou un retour de la période attend une validation.

Le solde théorique est provisoire tant qu'une caisse reste ouverte. Les écarts sont provisoires
tant qu'il reste un écart non résolu.

### Détail en trois clics

- `GET /api/dashboard` donne le total.
- `GET /api/dashboard/:indicateur/items` donne la liste, au plus 500 lignes, les plus récentes
  d'abord. Une ligne non confirmée est marquée.
- `GET /api/operations/:id` donne le détail : auteur, poste, caisse, heure sur le poste et heure
  du serveur, montant, motif, ticket complet pour une vente. L'historique regroupe les
  contre-opérations rattachées (`linked_operation_id`) et les opérations qui citent celle-ci,
  chacune ouvrable à son tour.

Quand une ligne ne vient pas du journal, elle renvoie vers l'écran qui la gère :

- une session vers Caisses et sessions ;
- un produit ou un lot vers Stock ;
- une vente hors-ligne vers Ventes hors-ligne.

### Droits

L'accès demande le droit **« Tableau de bord et rapports — Consulter »**, et sa portée
s'applique à chaque chiffre, à chaque liste et au détail :

- **toute l'officine** ;
- **équipe** : les membres actuels des groupes dont la personne est responsable, plus
  elle-même ;
- **soi**.

Pour une portée limitée, une opération hors portée répond « introuvable ». Les indicateurs de
stock restent ceux de l'officine entière : ils n'ont pas d'auteur.

## Conséquences

- **Aucune migration :** le lot ne fait que lire.
- **Charge :** le calcul à la lecture coûte une dizaine de requêtes par affichage et par minute,
  ce qui reste raisonnable pour une officine. Si un mois chargé devient lent, on ajoutera des
  index plutôt qu'un cache.
- **Exports :** ils viendront au 3e lot. Ils reprendront les mêmes calculs et y ajouteront leurs
  métadonnées (date d'extraction, période, auteur, filtres).
