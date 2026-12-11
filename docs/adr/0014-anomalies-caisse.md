# ADR-0014 — Suivi des écarts de caisse (anomalies)

**Statut** : proposée · **Date** : 2026-12-11 · **Mise en œuvre** : `packages/domain/src/anomaly.ts`, `apps/api/migrations/0013_anomalies_caisse.sql`, `apps/api/src/cash/anomaly.service.ts`, écran `apps/backoffice/src/screens/Anomalies.tsx`

## Contexte

L'ADR-0013 enregistre l'écart d'une passation au nom du sortant et la réserve de l'entrant, mais
rien ne garantit que quelqu'un s'en occupe. Le PRD (règles de passation) demande que l'entrant
puisse confirmer « avec réserve » et que l'écart soit alors **ouvert en anomalie et traité par une
personne habilitée** ; le parcours « clôture de session » du cahier des charges demande la même
chose pour un écart à la fermeture.

## Décision

- **Ouverture automatique**, dans la transaction qui termine la session : une anomalie s'ouvre si
  l'écart (compté − attendu) n'est pas nul, à la fermeture comme à la passation, ou si l'entrant a
  accepté avec réserve. Une caisse juste n'ouvre rien. Une session ouvre au plus une anomalie.
- **Responsable** : la personne de la session terminée (le sortant). L'entrant d'une passation
  est noté comme concerné.
- **Justification** : seule la personne responsable peut ajouter une ou plusieurs explications
  (droit « Session de caisse — Créer »), tant que l'anomalie est ouverte.
- **Conclusion** : une personne avec « Session de caisse — Valider » clôt l'anomalie avec une
  conclusion motivée (3 à 500 caractères). Elle ne peut pas clore une anomalie qui la concerne
  (responsable ou entrant) : pas d'auto-validation. Exception : le **titulaire**, qui n'a personne
  au-dessus de lui. Un refus est journalisé (`cash.anomaly_resolve_refused`).
- **Ajout seul** : `cash_anomalies` (une ligne par session concernée, identifiant = opération de
  fermeture ou de passation) et `cash_anomaly_events` (justifications et conclusion, identifiant
  = opération au journal `cash.anomaly.justify` / `cash.anomaly.resolve`). Le statut se déduit :
  ouverte tant qu'il n'y a pas de conclusion ; une seule conclusion possible (index unique).
- **Lecture** : toutes les anomalies avec « Session de caisse — Consulter » (portée tout / équipe)
  ou « Valider » ; sinon, avec « Créer », celles qui vous concernent. Le rapport de journée
  indique le nombre d'anomalies encore à traiter.

## Conséquences

- Le rôle Pharmacien a « Session de caisse — Valider » en délégation seulement : par défaut, seul
  le titulaire clôt. Il coche ce droit pour les personnes à qui il confie ce contrôle.
- Les écarts antérieurs à cette version n'ouvrent pas d'anomalie ; ils restent dans le rapport de
  journée.
- Pas de seuil de tolérance : un écart de 5 F ouvre une anomalie. Un seuil paramétrable pourra
  venir si les officines pilotes le demandent.
- La conclusion n'impute rien (pas de retenue, pas d'écriture comptable) : elle documente la
  décision.
