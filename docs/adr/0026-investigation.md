# ADR-0026 — Investigation : recherche, filtres, historiques et comparatif (2e lot du S11)

**Statut** : proposée · **Date** : 2026-12-12 · **Mise en œuvre** : `packages/domain/src/investigation.ts`, `apps/api/src/dashboard/investigation.service.ts`, `apps/api/src/dashboard/scope.ts`, `apps/backoffice/src/screens/Investigation.tsx`

## Contexte

Le PRD (Epic G, capacités d'investigation) demande :

- des **filtres** : date, heure, poste, caissier, équipe, produit, moyen de paiement, statut de
  synchronisation ;
- une **recherche** d'opération par numéro de ticket, montant, utilisateur, produit, date ou
  identifiant ;
- l'**historique** des changements de prix, annulations, remises, remboursements et
  régularisations ;
- une **vue comparative** entre équipes et shifts, sans attribuer automatiquement un écart
  contesté.

Décisions de la titulaire (2026-12-12) :

- **Écran :** un écran **Investigation** séparé du tableau de bord. Chaque résultat ouvre le même
  détail d'opération que le tableau de bord (ADR-0025).
- **Historiques :** des **raccourcis de filtre**, pas un onglet par type.
- **Comparatif :** il fait partie de ce lot.
- **Période :** les **7 dernières journées de caisse** par défaut, **92 au plus** par recherche,
  et **500 résultats** affichés au plus.

## Décision

### Recherche

`GET /api/investigation/search` cherche dans le **journal des opérations**, la source unique
déjà chaînée. Les refus tracés (`*_refused`) restent au journal d'audit et n'apparaissent pas
ici.

Les filtres :

- **Période et heure :** période en journées de caisse. L'heure est celle de Dakar, et une plage
  peut passer minuit (22:00 → 06:00).
- **Équipe :** l'auteur était membre de l'équipe **au moment de l'opération**. Les affectations
  datées sont conservées (ADR-0005).
- **Produit :** l'opération a fait bouger ce produit, a changé son prix, ou en a fait la demande.
- **Moyen de paiement :** la vente concernée a été payée par ce moyen, après corrections
  éventuelles. Le filtre s'applique aussi à ses annulations et à ses corrections de paiement.
- **Synchronisation :** faite en ligne, faite hors-ligne puis synchronisée, ou **en attente de
  décision**. Ces ventes en attente ne sont pas encore au journal et sont lues dans
  `offline_sale_issues`.

La recherche libre devine ce que vise le texte saisi :

- un identifiant cherche l'opération, ses contre-opérations et sa vente ;
- un nombre cherche un n° de ticket ou un montant ;
- un texte cherche un nom de personne, un produit ou un motif.

Chaque ligne affiche l'auteur, le **validateur** (seconde validation, décision sur une demande),
le motif, le poste et le montant.

### Raccourcis vers les historiques

Les raccourcis pré-remplissent un filtre de type d'opération :

- changements de prix ;
- annulations et remboursements ;
- remises (ventes remisées) ;
- corrections de paiement ;
- entrées et sorties de caisse ;
- régularisations de stock ;
- validations et refus.

### Comparatif

`GET /api/investigation/compare?by=group|shift|user|device` compte les ventes, annulations, remises et écarts
de la période :

- **par équipe :** selon l'appartenance de l'auteur au moment de l'opération. Les opérations
  d'une personne sans équipe sont comptées sous « Sans équipe ».
- **par shift :** selon le créneau du shift (ADR-0016).
- **par personne** (`by=user`, ajouté le 2026-12-28) : selon l'auteur ; un écart va au responsable
  de la caisse. Les comptes actifs sans opération apparaissent à zéro.
- **par poste** (`by=device`, ajouté le 2026-12-28) : selon l'appareil de la vente, de la demande
  d'annulation ou de la session de caisse.

Un **écart contesté**, c'est-à-dire une passation acceptée avec réserve, n'est **jamais imputé** :
il est compté à part, « non attribué ».

### Droits

L'investigation demande le même droit que le tableau de bord, « Tableau de bord et rapports —
Consulter », et applique la même portée (officine, équipe ou soi), désormais partagée par
`scope.ts`. Les choix proposés dans les filtres (`/api/investigation/options`) respectent aussi
cette portée.

## Conséquences

- **Aucune migration :** les recherches s'appuient sur les index existants, dont
  `operations (tenant_id, server_ts)`. Si une recherche sur 92 journées devient lente, on ajoutera
  un index ciblé.
- **Exports :** les exports PDF / Excel / CSV (3e lot) reprendront ces mêmes filtres, qui
  figureront dans leurs métadonnées.
