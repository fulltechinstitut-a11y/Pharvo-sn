# Architecture Decision Records

Chaque décision structurante est consignée ici (format : contexte, décision, conséquences).
Statuts : proposée · acceptée · remplacée.

| N°                                                  | Titre                                                                         | Statut                              |
| --------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------- |
| [0001](0001-monorepo-typescript.md)                 | Monorepo TypeScript (pnpm + Turborepo)                                        | proposée                            |
| [0002](0002-journal-append-only.md)                 | Journal d'opérations append-only et projections                               | acceptée                            |
| [0003](0003-montants-entiers-xof.md)                | Montants en entiers XOF et horodatage UTC                                     | proposée                            |
| [0004](0004-identite-sessions-mfa.md)               | Identité, sessions révocables et double authentification                      | acceptée                            |
| [0005](0005-groupes-roles-permissions.md)           | Groupes, rôles et matrice de permissions                                      | acceptée                            |
| [0006](0006-hebergement-base-supabase.md)           | Base hébergée sur Supabase (PostgreSQL managé)                                | proposée                            |
| [0007](0007-catalogue-lots-mouvements.md)           | Catalogue, lots et stock par mouvements typés                                 | proposée                            |
| [0008](0008-receptions-fournisseurs.md)             | Réceptions, fournisseurs et retours                                           | proposée                            |
| [0009](0009-vente-comptoir.md)                      | Vente au comptoir payée comptant                                              | proposée                            |
| [0010](0010-inscription-abonnements-admin.md)       | Inscription en ligne, abonnements et administration                           | proposée                            |
| [0011](0011-caisse-h24.md)                          | Caisse H24 : caisses, sessions de caisse et verrouillage                      | proposée                            |
| [0012](0012-credit-client.md)                       | Crédit client : fiches, plafonds, ventes à crédit et remboursements           | proposée                            |
| [0013](0013-passation-caisse.md)                    | Passation de caisse et rapport de journée                                     | proposée                            |
| [0014](0014-anomalies-caisse.md)                    | Suivi des écarts de caisse (anomalies)                                        | proposée                            |
| [0015](0015-rapprochement-electronique.md)          | Rapprochement des paiements électroniques en fin de session                   | proposée                            |
| [0016](0016-shifts-relais.md)                       | Shifts, heures de relais et journée de caisse                                 | proposée                            |
| [0017](0017-mot-de-passe-provisoire.md)             | Mot de passe provisoire et changement de mot de passe                         | proposée                            |
| [0018](0018-annulations-validations.md)             | Annulations, retours et validations en attente                                | proposée                            |
| [0019](0019-remises-prix.md)                        | Remises exceptionnelles et changements de prix                                | proposée                            |
| [0020](0020-mouvements-caisse.md)                   | Entrées, sorties et dépôts de caisse                                          | proposée                            |
| [0021](0021-correction-moyen-paiement.md)           | Correction du moyen de paiement                                               | proposée                            |
| [0022](0022-regularisation-stock.md)                | Régularisation de stock et casse avec seconde validation                      | proposée                            |
| [0023](0023-vente-hors-ligne.md)                    | Vente hors-ligne et synchronisation (1er lot du S10)                          | proposée                            |
| [0024](0024-resolution-ventes-hors-ligne.md)        | Résolution des ventes hors-ligne au back-office (2e lot du S10)               | proposée                            |
| [0025](0025-tableau-de-bord.md)                     | Tableau de bord gérant et détail en trois clics (1er lot du S11)              | proposée                            |
| [0026](0026-investigation.md)                       | Investigation : recherche, filtres, historiques et comparatif (2e lot du S11) | proposée                            |
| [0027](0027-exports.md)                             | Exports PDF / Excel / CSV avec métadonnées (3e lot du S11)                    | proposée                            |
| [0028](0028-inventaire.md)                          | Inventaire avec gel de zone (1er lot du S12)                                  | proposée                            |
| [0029](0029-recette.md)                             | Recette du MVP : fraude, concurrence, panne, charge (2e lot du S12)           | proposée                            |
| [0030](0030-sauvegarde-restauration.md)             | Sauvegarde chiffrée et restauration par officine (3e lot du S12)              | proposée                            |
| [0031](0031-rayons-coordonnees.md)                  | Rayons et emplacements, coordonnées publiques administrables                  | proposée                            |
| [0032](0032-acces-simplifie.md)                     | Inscription, activation et connexion simplifiées                              | proposée                            |
| [0033](0033-titulaire-sans-code.md)                 | Titulaire : e-mail et mot de passe, sans code à 6 chiffres                    | proposée                            |
| [0034](0034-caisse-depuis-le-back-office.md)        | Ouvrir et fermer sa caisse depuis le back-office                              | proposée                            |
| [0035](0035-registre-ventes-documents-reception.md) | Registre des ventes, bordereau et facture de réception                        | proposée                            |
| —                                                   | Poste de caisse : PWA ou coquille desktop (Tauri)                             | à décider après prototype (phase 1) |
