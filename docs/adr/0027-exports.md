# ADR-0027 — Exports PDF / Excel / CSV avec métadonnées (3e lot du S11)

**Statut** : proposée · **Date** : 2026-12-12 · **Mise en œuvre** : `packages/domain/src/exports.ts`, `apps/api/src/dashboard/export.service.ts`, `apps/api/src/dashboard/export-render.ts`, `apps/backoffice/src/screens/ExportButtons.tsx`

## Contexte

Le PRD (Epic G) demande des exports PDF, Excel et CSV qui portent la date d'extraction, la
période, l'auteur de l'export et les filtres appliqués. Critère d'acceptation : chaque export
contient ses métadonnées d'extraction.

Décisions de la titulaire (2026-12-12) :

- **Quoi :** les résultats de l'**investigation** (recherche et comparatif) et la **liste
  derrière chaque indicateur** du tableau de bord.
- **Volume :** jusqu'à **10 000 lignes**, avec les mêmes filtres que l'écran, qui en affiche 500.
  Au-delà, l'export est refusé avec une demande d'affiner la recherche.
- **Trace :** **chaque export est tracé au journal**. Exporter demande le droit **« Tableau de
  bord et rapports — Exporter »**.
- **Format Excel :** un **vrai fichier .xlsx**. Le CSV reste disponible à part.

## Décision

### Adresses

| Adresse                                   | Contenu                                                    |
| ----------------------------------------- | ---------------------------------------------------------- |
| `GET /api/exports/investigation?format=…` | Résultats de recherche, avec les mêmes filtres que l'écran |
| `GET /api/exports/compare?format=…&by=…`  | Comparatif par équipe ou par shift                         |
| `GET /api/exports/dashboard/:indicateur`  | Liste derrière un indicateur, pour la période choisie      |

Le format vaut `csv`, `xlsx` ou `pdf`. Le fichier est envoyé en téléchargement
(`Content-Disposition`), sans mise en cache. Son nom ne contient ni accent ni espace et indique
la période, par exemple `pharvo-investigation-2026-12-06-au-2026-12-12.xlsx`.

### Métadonnées

Chaque fichier porte :

- l'officine ;
- la date d'extraction, à l'heure de Dakar ;
- l'auteur de l'export ;
- la période, en journées de caisse ;
- les filtres appliqués, avec des noms plutôt que des identifiants ;
- le nombre de lignes ;
- des mentions « Attention » quand il le faut :
  - portée limitée à son équipe ou à ses propres opérations ;
  - formule et source de l'indicateur ;
  - raisons pour lesquelles un chiffre n'est pas définitif ;
  - écarts contestés non attribués.

### Formats

- **CSV :**
  - séparateur point-virgule et UTF-8 avec BOM, pour Excel en français ;
  - les métadonnées en tête, une ligne vide, puis le tableau.
- **xlsx :**
  - un onglet « Données » typé : dates en dates, montants en nombres entiers ;
  - un onglet « Métadonnées ».
- **PDF :**
  - A4 paysage, métadonnées en tête ;
  - en-tête de tableau répété à chaque page, pagination en pied de page ;
  - polices standard (jeu Windows-1252) : les rares caractères hors de ce jeu sont remplacés.
- **Toutes les sorties :** une cellule qui commence par `=`, `+`, `-` ou `@` est préfixée d'une
  apostrophe. Elle ne peut donc pas être lue comme une formule (injection CSV / Excel).

### Trace

Chaque export ajoute une opération `report.export` au journal chaîné. Elle porte le type, le
titre, le format, la période, les filtres, le nombre de lignes et la portée. Les exports se
retrouvent donc dans l'investigation elle-même : rechercher le nom de la personne fait remonter
ses exports.

### Bibliothèques

- `exceljs` écrit les classeurs .xlsx.
- `pdfkit` écrit les PDF.

Les deux sont maintenues et n'ont pas de dépendance native, donc elles fonctionnent sur Vercel.

## Conséquences

- **Aucune migration.**
- **Déploiement :** `pdfkit` lit ses fichiers de police au moment de l'exécution. Il faut
  vérifier, après déploiement, qu'un export PDF fonctionne sur l'API en ligne.
- **Charge :** un export de 10 000 lignes reste dans la limite de 30 s de la fonction Vercel. Si
  ce n'est plus le cas, on passera à un export asynchrone.
