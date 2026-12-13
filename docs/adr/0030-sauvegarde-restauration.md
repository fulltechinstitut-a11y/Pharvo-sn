# ADR-0030 — Sauvegarde chiffrée et restauration par officine (3e lot du S12)

**Statut** : proposée · **Date** : 2026-12-12 · **Mise en œuvre** : `apps/api/src/backup/tenant-backup.ts`, `apps/api/scripts/backup.ts`, `apps/api/scripts/restore.ts`, `.github/workflows/backup.yml`, `apps/api/test/backup.int.test.ts`, `docs/exploitation.md`

## Contexte

Le PRD (§18) exige une restauration en moins de 4 h. Les sauvegardes de Supabase restaurent la
base entière : restaurer une officine reviendrait à ramener toutes les autres en arrière.

Décisions de la titulaire (2026-12-12) :

- export chiffré **par officine**, restaurable seul, vérifié par la chaîne du journal ;
- tâche **GitHub Actions chaque nuit** (3 h, Dakar), fichiers gardés 30 jours hors de Supabase ;
  secrets ajoutés par la titulaire elle-même ;
- preuve : **test CI** à chaque modification + **exercice chronométré** sur une copie, jamais
  sur la production ;
- documentation : manuel d'exploitation + guides titulaire et caissier.

## Décision

- **Périmètre** : `tenants` + toutes les tables ayant `tenant_id`, découvertes dans le
  catalogue (une nouvelle table est sauvegardée sans changer le code). Exclues : les sessions de
  connexion. Les administrateurs de plateforme cités par l'officine sont joints (ajoutés s'ils
  manquent, jamais modifiés).
- **Export** : transaction `REPEATABLE READ READ ONLY` (instantané cohérent), lignes en JSON
  (`to_jsonb`), journal dans l'ordre de la chaîne. Ordre d'insertion calculé depuis les clés
  étrangères (refus explicite en cas de cycle).
- **Chiffrement** : gzip puis AES-256-GCM, clé `BACKUP_KEY` de 32 octets ; en-tête authentifié.
  Mauvaise clé ou fichier altéré : refus.
- **Restauration** : une transaction ; refus si les migrations de la base cible diffèrent, si
  l'officine existe (sauf `--replace`) ; `--confirm <identifiant>` obligatoire. Les déclencheurs
  métier (ajout seul, gel, auto-validation…) sont suspendus pendant la transaction car les
  lignes ont déjà été validées à leur écriture ; les clés étrangères restent contrôlées. Les
  séquences sont recalées. La chaîne du journal est vérifiée ensuite.
- **Verrous** : toutes les tables de l'officine sont verrouillées d'un coup, en mode exclusif et **sans attente** (`NOWAIT`) ; si l'une est occupée, tout est relâché et la tentative recommence (300 fois au plus). La restauration n'attend donc jamais en tenant un verrou et ne peut pas provoquer d'interblocage avec les ventes en cours (constaté en CI avec la première version, qui suspendait les déclencheurs table par table).
- **Rôle** : propriétaire des tables (celui des migrations), jamais `pharvo_app`. Toutes les
  requêtes filtrent sur l'officine et posent `app.tenant_id`.

## Conséquences

- La CI prouve à chaque PR : export, effacement, restauration à l'identique (empreinte de toutes
  les lignes), journal intact, autre officine inchangée, durée mesurée.
- Les ventes envoyées après la dernière sauvegarde sont perdues en cas de perte totale ; celles
  encore en file sur les postes repartent (idempotence). Perte maximale : environ 24 h, à
  réduire plus tard (sauvegarde plus fréquente) si besoin.
- La clé est un point unique : sa copie hors GitHub fait partie de la mise en place.
- Les artefacts GitHub sont chiffrés ; GitHub n'en voit que la taille.
