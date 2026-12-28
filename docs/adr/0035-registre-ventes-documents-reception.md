# ADR-0035 — Registre des ventes, bordereau et facture de réception

**Statut** : proposée · **Date** : 2026-12-28 · **Complète** : ADR-0008, ADR-0011

## Contexte

Les pharmacies tiennent souvent un cahier papier des ventes. L'exploitant demande une page
équivalente, tenue par qui gère la caisse, avec les informations du client et le total de chaque
jour, ainsi que la facture et le bordereau de livraison à tirer depuis une réception.

## Décision

- **Un cahier de contrôle.** Une ligne du registre ne crée ni vente, ni encaissement, ni mouvement
  de stock : la même vente serait sinon comptée deux fois. Le total du jour est comparé aux ventes
  de PHARVO (jour calendaire, annulations et retours déduits).
- **Contenu.** Produits, montant et moyen de paiement obligatoires ; nom, téléphone et numéro de
  ticket facultatifs. Un ticket recopié est signalé « vérifié », « autre montant » ou
  « introuvable », sans bloquer la saisie.
- **Droits.** Inscrire : `cash_session:create`. Lire tout : `cash_session:view` hors portée
  « own », ou `validate` ; sinon, ses propres lignes. Annuler : l'auteur ou `validate`.
- **Correction.** Une ligne ne se modifie pas et ne se supprime pas (déclencheurs en base) : elle
  s'annule une fois, avec un motif, et sort du total.
- **Vie privée.** Le client et les produits ne sont pas copiés dans le journal d'audit.
- **Documents de réception.** Le bordereau reprend les quantités attendues, reçues, abîmées et
  acceptées ; la facture multiplie les quantités acceptées par le prix d'achat. Un brouillon porte
  la mention « PROVISOIRE », une réception annulée ne s'imprime pas.

## Conséquences

- La migration `0029` est à appliquer avant de déployer l'API.
- La facture est un document interne : elle le dit, et ne remplace pas l'original du fournisseur.
  Elle ne détaille pas la TVA, que PHARVO ne connaît pas.
