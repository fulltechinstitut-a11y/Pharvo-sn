# Guide du titulaire et du gérant

Le back-office (`https://pharvo-backoffice.vercel.app`) sert à piloter l'officine : équipe,
caisses, stock, contrôles. Le poste de caisse sert à vendre ; le caissier a son propre
[guide](guide-caissier.md).

## 1. Premiers pas

1. Une fois l'officine validée, ouvrir le lien reçu par e-mail (valable 48 heures), puis choisir
   son mot de passe. Lien perdu ou expiré : l'équipe PHARVO en renvoie un.
2. Ensuite, se connecter avec son **e-mail** et son **mot de passe**. Un nouvel
   appareil est ajouté tout seul à la liste **Postes** ; retirer ceux qu'on ne reconnaît pas. **Mot de passe oublié ?** sur
   l'écran de connexion envoie un lien valable 1 heure.
   Compte créé avant cette version : l'identifiant marche toujours ; ajouter son adresse dans le
   menu, **Mon adresse e-mail**.
3. Un employé peut utiliser le back-office sur un appareil où le titulaire s'est déjà connecté.
4. **Postes (appareils)** : enregistrer chaque poste de caisse ; un poste perdu se révoque ici.
5. **Utilisateurs**, **Rôles et permissions**, **Groupes et équipes** : créer chaque membre de
   l'équipe avec son rôle (caissier, pharmacien, gérant…). Une personne = un compte.
6. **Caisses et sessions** : tout ce qui concerne les caisses. Créer les tiroirs, **ouvrir et
   fermer sa caisse**, noter une entrée ou une sortie d'argent, passer la caisse à un collègue,
   suivre celles de l'équipe, expliquer et clôturer les écarts. Les ventes se
   font dans l'application de caisse, sur l'appareil choisi à l'ouverture.
7. **Catalogue et lots** : produits, prix, codes-barres, **emplacement** (rayon), lots et dates
   de péremption. Un changement de prix demande un motif et reste dans l'historique.

## 2. Le quotidien

| Besoin                                       | Module                                              |
| -------------------------------------------- | --------------------------------------------------- |
| Vue de la journée (ventes, caisses, alertes) | **Tableau de bord**                                 |
| Ouvrir, fermer une caisse, régler un écart   | **Caisses et sessions**                             |
| Tenir le cahier des ventes, total du jour    | **Registre des ventes**                             |
| Contrôler la journée                         | **Journée de caisse**                               |
| Valider annulations, remises, corrections    | **Validations en attente**                          |
| Ventes faites hors-ligne qui posent problème | **Ventes hors-ligne**                               |
| Clients et crédit                            | **Clients et crédit**                               |
| Ruptures, péremptions proches                | **Stock et alertes**                                |
| Livraisons des fournisseurs                  | **Réceptions et fournisseurs**                      |
| Imprimer un bordereau ou une facture         | **Réceptions et fournisseurs**, ouvrir la réception |
| Retrouver une opération, comparer            | **Investigation**                                   |
| Totaux par équipe, shift, personne ou poste  | **Investigation**, onglet **Comparatif**            |
| Qui a fait quoi, qui s'est connecté          | **Historique et accès**                             |

**Registre des ventes** : l'équivalent du cahier papier. La personne qui tient une caisse y inscrit
le client, les produits, le montant et, si elle veut, le numéro du ticket. PHARVO donne le total de
chaque jour et la différence avec les ventes enregistrées. Le registre ne change **ni la caisse ni
le stock**. Une erreur s'annule avec un motif ; la ligne reste visible.

Toute opération sensible demande une **seconde personne** : personne ne valide sa propre
demande. Les seuils (par exemple 10 000 F par défaut pour une sortie de caisse) se règlent dans
les paramètres de l'officine.

Les exports (PDF, Excel, CSV) portent la date, l'auteur et les filtres utilisés, et sont
eux-mêmes enregistrés.

## 3. Rayons et inventaire

**Rayons** (facultatif) → créer vos rayons (Parapharmacie, Pédiatrie, Premiers soins…), puis
dans la fiche de chaque produit (**Catalogue et lots** → Modifier) choisir son rayon et, si
besoin, l'étagère, le niveau et l'emplacement (ex. E02 / N03 / P05). L'écran **Rayons** montre
pour chaque rayon le nombre de produits, les ruptures, les produits sous le seuil et les
péremptions proches. Ranger ou déplacer un produit **ne change jamais son stock**. Un rayon se
désactive, il ne se supprime pas. Le nom du rayon sert de zone d'inventaire.

1. **Inventaire** → ouvrir une campagne sur une **zone** (un ou plusieurs emplacements, ou toute
   la pharmacie). La zone est gelée : les ventes continuent, les autres mouvements de stock
   attendent.
2. Les compteurs saisissent ce qu'ils voient, **sans voir le stock théorique**.
3. Une **autre personne** que les compteurs revoit les écarts, donne un motif pour chacun, puis
   valide : le stock est ajusté et la zone dégelée. Ou annule la campagne.

## 4. Fin de journée

1. Chaque caissier clôture sa caisse ; le comptage se fait à l'aveugle.
2. **Journée de caisse** : vérifier les totaux par moyen de paiement et les écarts.
3. Un écart s'explique, il ne se « corrige » pas : la trace reste.

## 5. Sécurité et continuité

- Ne jamais partager un compte ni son mot de passe. Celui du titulaire ouvre toute l'officine : le
  choisir long et ne l'utiliser nulle part ailleurs.
- Un départ dans l'équipe : désactiver le compte le jour même.
- Les données de l'officine sont sauvegardées chaque nuit, chiffrées. En cas de perte, la
  restauration est faite par l'exploitant (moins de 4 h) ; les postes continuent hors-ligne
  pendant ce temps.
- Coupure de courant ou d'internet : les postes continuent de vendre et renvoient les ventes au
  retour du réseau.
