# ADR-0009 — Vente au comptoir payée comptant

**Statut** : proposée · **Date** : 2026-12-09 · **Mise en œuvre** : `packages/domain/src/sales.ts`, `apps/api/migrations/0008_ventes.sql`, `apps/api/src/sales/`, écran `apps/pos/src/Sale.tsx`

## Contexte

Le sprint S6 livre la vente (PRD D-01, D-02) sur le poste de caisse. Il est découpé en deux :
**S6a**, la vente payée en totalité (ce document), et **S6b**, le crédit client et le tiers payant
(IPM, assurances), qui demandent des fiches clients, des plafonds et des organismes. Les sessions
de caisse, la passation et les écarts restent au sprint suivant.

## Décision

- **Une vente, une opération.** En une transaction : contrôles, opération `sale.create` au journal
  (montant = total), vente, lignes, paiements, mouvements de stock `sale`. Si un contrôle échoue,
  rien n'est enregistré.
- **Identifiant choisi par le poste.** Le poste génère l'identifiant de la vente ; c'est aussi
  celui de l'opération. Un renvoi (réseau coupé, double clic) renvoie la même vente sans la compter
  deux fois — base du futur mode hors ligne.
- **Prix du catalogue.** Le poste envoie le prix affiché ; s'il ne correspond plus au catalogue, la
  vente est refusée. Remises et changements de prix au comptoir viendront avec leur validation
  (`discount_price`). Nom et prix sont copiés sur la ligne : le ticket ne change jamais.
- **Premier périmé, premier sorti.** Le serveur répartit chaque quantité sur les lots non périmés,
  du plus proche de la péremption au plus lointain, sous verrou par lot. Un lot périmé ne se vend
  pas. Le stock ne devient jamais négatif (contrôle applicatif puis invariant en base).
- **Paiement.** Espèces, Wave, Orange Money, carte. Une vente peut combiner plusieurs moyens ; leur
  somme est exactement le total. La monnaie ne se rend que sur les espèces. Wave et Orange Money
  ne sont pas reliés aux opérateurs : le caissier vérifie le paiement sur le téléphone du client
  et saisit la référence, obligatoire.
- **Médicament sur ordonnance.** Un produit marqué « ordonnance requise » demande la validation
  d'une personne habilitée (`sales:validate`, accordé au modèle « Pharmacien responsable » et au
  titulaire). Si le caissier ne l'est pas, un pharmacien co-signe sur le poste avec son
  identifiant et son PIN ou mot de passe, sans ouvrir de session. La co-signature ne peut pas être
  la sienne ; les échecs comptent pour le verrouillage du compte et sont journalisés. Le nom du
  validateur et la référence de l'ordonnance sont enregistrés avec la vente et imprimés sur le
  ticket. Les règles exactes restent à valider par le pharmacien référent.
- **Ticket.** Numéro continu par officine. Impression par le navigateur au format 80 mm, sans
  pilote spécial.
- **Consultation.** `sales:view` ; le modèle « Caissier » ne voit que ses propres ventes (portée
  `own`).
- **Vente figée.** Ventes, lignes et paiements sont en ajout seul. Annulation et retour client
  passeront par une contre-opération motivée (S9).

## Conséquences

- Les officines existantes gardent leurs rôles : le titulaire ajoute « Vente — valider » au rôle
  de ses pharmaciens dans le back-office.
- La vente exige une connexion au serveur ; le mode hors ligne reprendra le même identifiant de
  vente pour synchroniser sans doublon.
