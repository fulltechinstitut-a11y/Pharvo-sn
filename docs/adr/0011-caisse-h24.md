# ADR-0011 — Caisse H24 : caisses, sessions de caisse et verrouillage

**Statut** : proposée · **Date** : 2026-12-09 · **Mise en œuvre** : `packages/domain/src/cash.ts`, `apps/api/migrations/0010_caisse.sql`, `apps/api/src/cash/`, écrans `apps/pos/src/Cash.tsx` et `apps/backoffice/src/screens/Cash.tsx`

## Contexte

Le cahier des charges distingue trois notions : la caisse (tiroir physique ou logique), la session
de caisse (période de responsabilité d'une personne, avec son fonds) et la session utilisateur
(connexion). La pharmacie reste ouverte 24 h sur 24 ; les responsabilités changent sans fermer le
service. Jusqu'ici (S6a), une vente n'était rattachée à aucun fonds.

Décisions de la titulaire (2026-12-09) : pas de vente sans session de caisse ouverte ; fonds
initial déclaré en total ou, au choix, par billet et pièce ; verrouillage automatique du poste
après 10 minutes sans activité, réglable.

## Décision

- **Caisses.** Chaque officine commence avec « Caisse 1 » ; le titulaire en ajoute et change leur
  état (disponible, en maintenance, bloquée) avec un motif. Une caisse occupée ne peut pas être
  bloquée. Plusieurs caisses peuvent être ouvertes en même temps (C-06).
- **Session de caisse.** Ouverte par une personne, sur un poste, pour une caisse, avec le fonds
  initial (C-01). Une seule session ouverte par caisse et par personne (index uniques). Ouverture
  et fermeture sont des opérations du journal ; l'identifiant est choisi par le poste (un renvoi
  n'ouvre pas deux sessions). Une session ne change qu'une fois, d'ouverte à fermée (déclencheur).
- **Vente.** Une vente exige une session ouverte de son auteur sur le même poste ; elle y est
  rattachée (`sales.cash_session_id`, `operations.cash_session_id`). Les anciennes ventes restent
  sans session.
- **Fonds théorique.** Jamais saisi : fonds initial + part en espèces des ventes (formule du PRD ;
  entrées, sorties, remboursements et dépôts arriveront avec S9). Affiché en temps réel au poste et
  au back-office, avec les encaissements par moyen de paiement.
- **Fermeture.** La personne compte le tiroir sans voir le montant attendu (comptage à l'aveugle),
  en total ou par coupure ; l'écart (compté − attendu) est figé et visible du titulaire. La
  passation à deux personnes (sortant / entrant, réserve, anomalie) est l'objet du sprint S8.
- **Verrouillage.** Délai réglé par le titulaire (1 à 60 min, 10 par défaut). Le poste verrouillé
  ferme la session utilisateur (déverrouillage par PIN) mais pas la session de caisse.
- **Droits.** Ouvrir / fermer sa session : `cash_session:create` (caissier, et désormais
  pharmacien et responsable de shift dans les modèles). Consulter les sessions :
  `cash_session:view`. Caisses et délai : `settings:configure`.

## Conséquences

- Les rôles déjà créés à partir des anciens modèles ne reçoivent pas automatiquement le droit
  d'ouvrir une caisse : le titulaire l'ajoute dans « Rôles et permissions » si besoin.
- La clôture journalière (rapport sans fermer la caisse) et la passation arrivent avec S8.
