# ADR-0016 — Shifts, heures de relais et journée de caisse

**Statut** : proposée · **Date** : 2026-12-11 · **Mise en œuvre** : `packages/domain/src/shifts.ts`, `apps/api/migrations/0015_shifts.sql`, `apps/api/src/cash/cash.service.ts` (`shiftsWith`, `updateShifts`), `apps/api/src/cash/handover.service.ts` (`dayReport`), écrans `apps/backoffice/src/screens/Shifts.tsx`, `DayReport.tsx`, `apps/pos/src/Relay.tsx`

## Contexte

Le PRD demande de « configurer les périodes de shift et heures de relais » sans les coder en dur
(C-04, A-09 : horaires indicatifs, jours de présence, heures de relais) et une clôture
journalière qui soit « un rapport sur une période configurable ». Le rapport de journée
(ADR-0013) allait de minuit à minuit : une nuit de garde était coupée en deux rapports.

Décisions de la titulaire (2026-12-11) : les shifts servent au **rapport par shift**, à un
**rappel de relève au poste** et au **rattachement d'une équipe** (avec ses jours de présence) ;
la journée de caisse **commence au début du premier shift**.

## Décision

- **Réglage de l'officine** (`tenant_settings.shifts`, droit « Paramètres — Paramétrer ») : une
  liste ordonnée d'au plus 8 shifts `{ nom, heure de relais HH:MM, équipe ?, jours de présence }`.
  Les shifts se suivent dans l'ordre de la journée, sans faire deux fois le tour de l'horloge ;
  chaque shift finit quand le suivant commence, le dernier au début du premier, le lendemain.
  Noms distincts. Une équipe rattachée doit exister et être active ; elle est indicative et ne
  donne aucun droit. Chaque modification est journalisée (`settings.shifts.update`, avant/après).
- **Journée de caisse** : du premier relais au même relais le lendemain (heure de Dakar). Sans
  shift : de minuit à minuit, comme avant. Sans date, le rapport prend la journée en cours ; à
  3 h du matin avec un premier relais à 8 h, c'est encore celle de la veille.
- **Rapport par shift** : pour chaque shift de la journée, ventes (nombre, total), passations, et
  écarts d'espèces des sessions terminées pendant le shift. Les totaux de la journée restent.
- **Rappel de relève** : pendant le quart d'heure qui suit une heure de relais, si le jour fait
  partie des jours de présence du shift, le poste qui a une caisse ouverte affiche un bandeau
  « Heure de relève » avec « Passer la caisse » (si la personne en a le droit) et « Plus tard ».
  Rien n'est bloqué ni fermé.

## Conséquences

- Les jours de présence sont ceux du **début** du shift : une nuit de vendredi à samedi qui
  commence à 00:00 est rattachée au samedi.
- Les postes lisent les shifts à leur chargement : un changement s'applique au prochain
  chargement de l'écran.
- Le rappel ne vérifie pas qui est présent : il ne remplace ni ne déclenche la passation.
- Changer le premier relais change les bornes des journées passées dans le rapport (calculées à
  la lecture). Le journal garde l'historique des réglages.
