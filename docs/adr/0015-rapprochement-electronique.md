# ADR-0015 — Rapprochement des paiements électroniques en fin de session

**Statut** : proposée · **Date** : 2026-12-11 · **Mise en œuvre** : `packages/domain/src/cash.ts` (`ELECTRONIC_METHODS`, `expectedElectronic`, `electronicGaps`), `apps/api/migrations/0014_rapprochement_electronique.sql`, `apps/api/src/cash/cash.service.ts` (`reconcileElectronic`), `apps/api/src/cash/handover.service.ts`, écrans `apps/pos/src/Cash.tsx`, `apps/backoffice/src/screens/Anomalies.tsx` et `DayReport.tsx`

## Contexte

Le cahier des charges (parcours « passation ») demande un **rapprochement par mode de paiement**,
et le PRD liste les « paiements électroniques à rapprocher » dans le contenu minimal d'une
passation. Jusqu'ici seules les espèces étaient comptées : un paiement Wave enregistré au poste
mais jamais reçu sur le téléphone marchand passait inaperçu.

Décisions de la titulaire (2026-12-11) : saisie **à l'aveugle** ; **le sortant seul** rapproche
(l'entrant ne reprend que les espèces).

## Décision

- **Moyens rapprochés** : Wave, Orange Money, carte bancaire. Le crédit client n'est pas un
  encaissement et n'est pas rapproché.
- **Saisie à l'aveugle** : à la fermeture et à l'étape 1 de la passation, la personne responsable
  recopie le total de la session vu sur son téléphone marchand Wave / Orange Money et sur le
  relevé du terminal de paiement. Le formulaire ne montre pas le montant attendu. Un champ vide
  vaut 0.
- **Attendu par moyen** = ventes encaissées par ce moyen + remboursements de crédit reçus par ce
  moyen dans la session. Écart = déclaré − attendu.
- **Obligatoire dès qu'un paiement électronique est attendu** : sans déclaration, la fermeture ou
  la passation est refusée (400). Sans paiement électronique, la déclaration reste facultative.
- **Figé** dans la session : `closing_electronic` (déclaré) et `closing_electronic_expected`
  (attendu), en même temps que le comptage des espèces ; repris dans l'opération du journal
  (`cash.session.close` / `cash.handover`).
- **Anomalie** (ADR-0014) : un écart sur un seul moyen suffit à en ouvrir une, au nom du
  sortant ; `cash_anomalies.electronic_gaps` garde les moyens en écart (ex. `{"wave": -200}`).
- **L'entrant** ne déclare rien : les paiements électroniques ne sont pas dans le tiroir.

## Conséquences

- Comme pour les espèces, le résumé « Ma caisse » du poste affiche les encaissements par moyen en
  temps réel (fonds théorique, C-01) : l'aveugle porte sur le formulaire, pas sur toute la session.
- Le rapprochement se fait sur le total de la session, pas transaction par transaction ; les
  références Wave / Orange Money restent sur chaque vente pour l'investigation.
- Les sessions fermées avant cette version n'ont pas de rapprochement électronique.
