# ADR-0013 — Passation de caisse et rapport de journée

**Statut** : proposée · **Date** : 2026-12-09 · **Mise en œuvre** : `packages/domain/src/handover.ts`, `apps/api/migrations/0012_passation.sql`, `apps/api/src/cash/handover.service.ts`, écrans `apps/pos/src/Cash.tsx` (passation) et `apps/backoffice/src/screens/DayReport.tsx`, `Handovers.tsx`

## Contexte

Une officine de garde tourne H24 avec plusieurs équipes (ADR-0011). Fermer la caisse puis la
rouvrir à chaque relève fait perdre du temps et laisse un moment où personne n'est responsable
du tiroir. Il faut aussi savoir, en fin de journée, ce qui a été encaissé, par quel moyen, et où
sont les écarts, sans fermer les caisses.

Décisions de la titulaire (2026-12-09) : l'entrant **recompte lui-même** ; la passation se fait
**sur le même poste** ; le **rapport de journée** est livré avec la passation.

## Décision

- **Passation sur le poste**, en deux temps, chacun à l'aveugle :
  1. le sortant compte le tiroir sans voir le montant attendu (consignes facultatives) ;
  2. l'entrant s'identifie sur le poste (identifiant + PIN) et recompte sans voir le chiffre du
     sortant. Si les deux comptes diffèrent, il recompte ou accepte **avec réserve** en
     l'expliquant (motif obligatoire, au moins 3 caractères).
- **Une seule transaction** : la session du sortant est close (écart compté − attendu à son nom)
  et celle de l'entrant est ouverte sur la même caisse et le même poste, avec pour fonds le
  montant compté par l'entrant. La caisse n'est jamais fermée ; aucune vente ne s'intercale
  (verrou de caisse et verrou de la session).
- **Journal** : opération `cash.handover` au nom du sortant, puis `cash.session.open` au nom de
  l'entrant. Les identifiants sont choisis par le poste : un renvoi ne crée pas deux passations.
  Un entrant mal identifié est refusé et journalisé (`cash.handover_refused`).
- **Droits** : sortant et entrant doivent avoir « Session de caisse — créer » et
  « Passation — créer » (ajouté au modèle Pharmacien ; à cocher pour les autres rôles). L'entrant
  ne doit pas avoir d'autre session ouverte.
- **Table `cash_handovers`** en ajout seul : attendu, deux comptes, notes, statut
  (`accepted` / `reserved`).
- **Rapport de journée** (back-office, imprimable) pour une date de Dakar : ventes et
  encaissements par moyen (dont crédit), remboursements de crédit, sessions de la journée et leur
  fin (fermée / passée), passations, écarts des sessions terminées, caisses ouvertes et espèces
  attendues. Il ne ferme rien. Réservé aux personnes qui voient toutes les sessions.

## Conséquences

- Les rôles existants n'obtiennent pas automatiquement « Passation — créer » : le titulaire
  l'ajoute dans « Rôles et permissions ».
- Pas encore de suivi d'un écart jusqu'à sa résolution (justification après coup, validation par
  le titulaire) : prévu avec les anomalies (GARDE).
- La passation entre deux postes différents n'est pas prévue : on passe la caisse là où elle est.
