# ADR-0024 — Résolution des ventes hors-ligne au back-office (2e lot du S10)

**Statut** : proposée · **Date** : 2026-12-12 · **Mise en œuvre** : `packages/domain/src/offline.ts`, `apps/api/migrations/0023_resolution_hors_ligne.sql`, `apps/api/src/sales/offline-issues.*`, `apps/api/src/sales/offline-attribution.ts`, `apps/backoffice/src/screens/OfflineSales.tsx`

## Contexte

Le 1er lot (ADR-0023) garde côté serveur, sans jamais les résoudre seules, les ventes hors-ligne
qui ne passent plus : **conflit** (dernier article vendu ailleurs) ou **rejet** (compte désactivé,
droit retiré, caisse fermée, ordonnance…). La marchandise a pourtant été remise et l'argent
encaissé : il faut une décision humaine, tracée.

Décisions de la titulaire (2026-12-12) :

- décident le **titulaire** et toute personne ayant le droit dédié **« Ventes hors-ligne à
  résoudre — Valider »** ; jamais la personne qui a fait la vente ;
- conflit de stock : **régulariser puis enregistrer** ;
- rejet : **motif obligatoire**, et le montant encaissé reste visible comme **« encaissé
  hors-ligne non enregistré »** dans la caisse et le rapport de journée ;
- les autres rejets sont **enregistrables dans une caisse ouverte** ; ordonnance seulement par qui
  peut valider une délivrance.

## Décision

- **Nouveau module de permission** `offline_sales` : `view` pour consulter, `validate` pour
  décider. Pharmacien responsable : `view` accordé, `validate` délégable.
- **Écran « Ventes hors-ligne »** (back-office) : ventes à résoudre en premier, avec la raison,
  les lignes, le manque de stock du moment, les paiements et la caisse d'origine.
- **Caisse d'origine** : la session de la même personne, sur le même poste, ouverte à l'heure de
  la vente (tolérance de 10 min pour l'horloge du poste).
- **Enregistrer** : la vente garde son identifiant, son heure d'origine et son auteur (le
  caissier, même désactivé depuis). Elle va dans la caisse d'origine si elle est ouverte, sinon
  dans une caisse ouverte choisie (où l'argent doit être déposé). La décision tient lieu de
  validation : remise acceptée sans seconde validation, ordonnance seulement si le décideur a
  `sales:validate` (sinon refus). Manque de stock : une **régularisation d'entrée** (motif « Vente
  hors-ligne du … : boîte remise ») est écrite au nom du décideur sur le lot valide le plus proche
  de sa péremption, sans seconde validation (la décision en est une). Sans lot valide : refus,
  réceptionner d'abord. Tout est écrit dans une seule transaction, avec `resolvedBy` au journal.
- **Rejeter** : motif de 3 à 300 caractères. Aucune vente, aucun mouvement de stock.
- **Une seule décision par vente**, figée (`offline_sale_decisions`, ajout seul), journalisée
  (`offline_sale.record` / `offline_sale.reject`).
- **Encaissé hors-ligne non enregistré** : par caisse (ventes en attente ou rejetées rattachées à
  la session), affiché à la caisse et au back-office et cumulé dans le rapport de journée, avec le
  nombre de ventes encore à résoudre. Il explique un excédent ; il **n'entre pas** dans le fonds
  théorique.
- **Retour au poste** : le poste renvoie, au plus toutes les 5 minutes, ses ventes en conflit ou
  rejetées ; le même envoi idempotent rapporte « confirmée » (avec le numéro de ticket) ou
  « rejetée au back-office » (avec le motif), puis le poste arrête de demander.

## Conséquences

- Une vente enregistrée dans une caisse fermée depuis n'est pas possible : son fonds théorique
  est figé. L'argent passe alors par une autre caisse ouverte, choisie explicitement.
- L'excédent d'une caisse fermée avec des ventes rejetées reste un écart de caisse ordinaire
  (ADR-0014), expliqué par la ligne « hors-ligne non enregistré ».
- **3e lot** : tests de coupure de 8 h, renvois multiples, panne électrique sur le matériel pilote.
