# ADR-0029 — Recette du MVP : fraude, concurrence, panne, charge (2e lot du S12)

**Statut** : proposée · **Date** : 2026-12-12 · **Mise en œuvre** : `apps/api/test/recette.int.test.ts`, `apps/api/scripts/load-test.ts`, `docs/recette.md`

## Contexte

Le PRD (§18) n'accepte le MVP que si six familles de tests passent : fonctionnels, fraude et
contournement, concurrence multi-postes, coupure réseau, panne électrique et restauration. Les
coupures d'Internet sont testées depuis le S10. Le PRD (§15) fixe aussi un temps de réponse
inférieur à 1 s après un scan ou une recherche.

Décisions de la titulaire (2026-12-12) :

- **Périmètre :** la recette §18 complète.
- **Charge :** mesurée en CI et par un script contre l'API en ligne, lancé seulement à sa
  demande.
- **Failles :** toute faille trouvée est **corrigée dans ce lot**, avec le test qui la prouve
  fermée.

## Décision

Une suite `recette.int.test.ts` rejoue les familles qui manquaient, contre une vraie base
PostgreSQL, à chaque modification.

### Fraude

La suite vérifie que :

- un appel sans droit est refusé et journalisé ;
- une demande n'est jamais validée par son auteur ;
- un jeton falsifié est refusé, de même que des identifiants présentés depuis le poste d'une
  autre officine ;
- une autre officine ne voit ni n'écrit rien de la première.

Contre la réécriture d'un solde, la suite agit **directement en base, avec le rôle de
l'application**, pas seulement par l'API. Toute réécriture y est refusée : journal, mouvements
de stock, ventes, paiements, fonds de caisse, écritures de crédit, comptages d'inventaire. Une
faille de l'API ne pourrait donc pas réécrire l'histoire.

### Concurrence

La suite vérifie que :

- le dernier article vendu sur deux postes à la fois donne une vente et un refus (409) ;
- deux ouvertures simultanées de la même caisse donnent une seule session ;
- une même vente envoyée cinq fois en parallèle donne un seul ticket ;
- une demande validée par deux personnes à la fois n'est appliquée qu'une fois.

### Panne électrique

- **Coupure côté serveur :** la transaction de la vente écrit tout, puis échoue avant sa
  validation. Rien n'est enregistré, et le renvoi par le poste passe une seule fois.
- **Redémarrage du serveur :** les sessions, les ventes et le journal sont intacts.
- **Coupure côté poste :** elle est déjà couverte, au S10, par le test de coupure de la caisse.

### Charge

- **Ventes en parallèle :** 10 postes vendent 15 fois chacun. Il ne doit y avoir ni erreur, ni
  doublon de ticket, et le stock doit être juste ; les latences sont affichées dans le rapport
  de CI.
- **Recherche et scan :** sur un catalogue de 5 000 produits, la médiane doit rester sous 1 s.
- **Mesure en ligne :** le script `load:test` mesure la recherche et le scan contre l'API en
  ligne, avec 10 postes en parallèle (p95 < 1 s). Il ne fait que lire. Le jeton et l'adresse
  sont fournis par variables d'environnement et ne sont jamais écrits dans le dépôt.

### Tableau de recette

`docs/recette.md` relie chaque scénario du PRD au test, ou au protocole du pilote, qui le
vérifie.

## Conséquences

- **Ventes sérialisées :** les ventes d'une officine sont enregistrées une à la fois (verrou par
  officine). C'est ce qui garantit des numéros de ticket continus et l'absence de doublon. Le
  débit est donc borné par la durée d'une vente, de l'ordre de quelques dizaines de
  millisecondes, ce qui reste très au-dessus du rythme d'un comptoir. Un groupe d'officines
  n'est pas concerné, puisque chaque officine a son propre verrou.
- **Restauration :** elle reste au 3e lot du S12.
