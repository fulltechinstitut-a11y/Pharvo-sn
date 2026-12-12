/**
 * Exports PDF / Excel / CSV (S11, 3e lot ; ADR-0027). Décisions de la titulaire (2026-12-12) :
 * on exporte l'investigation (recherche et comparatif) et la liste derrière chaque indicateur du
 * tableau de bord ; jusqu'à 10 000 lignes ; chaque export est tracé au journal ; Excel en vrai
 * .xlsx avec un onglet « Métadonnées ». Chaque fichier porte la date d'extraction, la période,
 * l'auteur de l'export et les filtres appliqués (PRD Epic G).
 */

export const EXPORT_FORMATS = ['csv', 'xlsx', 'pdf'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export const EXPORT_FORMAT_LABELS: Record<ExportFormat, string> = {
  csv: 'CSV',
  xlsx: 'Excel',
  pdf: 'PDF',
};

export const EXPORT_MIME: Record<ExportFormat, string> = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
};

export const EXPORT_MAX_ROWS = 10_000;

export const EXPORT_KINDS = ['investigation', 'compare', 'indicator'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

export type ExportColumnType = 'text' | 'money' | 'number' | 'datetime';

export interface ExportColumn {
  key: string;
  label: string;
  type: ExportColumnType;
}

export type ExportCell = string | number | null;

export interface ExportTable {
  /** Titre du rapport, aussi utilisé pour le nom du fichier. */
  title: string;
  columns: ExportColumn[];
  rows: Record<string, ExportCell>[];
  /** Métadonnées d'extraction, dans l'ordre d'affichage. */
  metadata: { label: string; value: string }[];
}

const DAKAR = new Intl.DateTimeFormat('fr-FR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'Africa/Dakar',
});

export const formatExportDateTime = (iso: string) => DAKAR.format(new Date(iso));
const frDay = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

/** Métadonnées communes : date d'extraction, auteur, officine, période, filtres, lignes. */
export function exportMetadata(m: {
  pharmacyName: string;
  authorName: string;
  extractedAt: string;
  firstDay: string;
  lastDay: string;
  filters: { label: string; value: string }[];
  rowCount: number;
  notes?: string[];
}): { label: string; value: string }[] {
  return [
    { label: 'Officine', value: m.pharmacyName },
    { label: 'Date d’extraction', value: formatExportDateTime(m.extractedAt) },
    { label: 'Extrait par', value: m.authorName },
    {
      label: 'Période',
      value:
        m.firstDay === m.lastDay
          ? `Journée de caisse du ${frDay(m.firstDay)}`
          : `Journées de caisse du ${frDay(m.firstDay)} au ${frDay(m.lastDay)}`,
    },
    {
      label: 'Filtres appliqués',
      value: m.filters.length
        ? m.filters.map((f) => `${f.label} : ${f.value}`).join(' ; ')
        : 'Aucun',
    },
    { label: 'Lignes', value: String(m.rowCount) },
    ...(m.notes ?? []).map((n) => ({ label: 'Attention', value: n })),
  ];
}

/** Valeur affichée d'une cellule (CSV, PDF). Les montants restent des nombres entiers. */
export function exportCellText(type: ExportColumnType, v: ExportCell): string {
  if (v === null || v === '') return '';
  if (type === 'datetime') return formatExportDateTime(String(v));
  return String(v);
}

const csvField = (s: string) => (/[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/**
 * CSV lisible par Excel en français : séparateur point-virgule, UTF-8 avec BOM, métadonnées en
 * tête, une ligne vide, puis le tableau. Les cellules qui commencent par = + - @ sont
 * neutralisées (injection de formule).
 */
export function toCsv(t: ExportTable): string {
  const safe = (s: string) => (/^[=+\-@\t\r]/.test(s) && !/^-?\d+$/.test(s) ? `'${s}` : s);
  const line = (cells: string[]) => cells.map((c) => csvField(safe(c))).join(';');
  const out = [
    line([t.title]),
    ...t.metadata.map((m) => line([m.label, m.value])),
    '',
    line(t.columns.map((c) => c.label)),
    ...t.rows.map((r) => line(t.columns.map((c) => exportCellText(c.type, r[c.key] ?? null)))),
  ];
  return `\uFEFF${out.join('\r\n')}\r\n`;
}

/** Nom de fichier sans accents ni espaces : `pharvo-investigation-2026-12-06-au-2026-12-12.xlsx`. */
export function exportFileName(
  kind: string,
  firstDay: string,
  lastDay: string,
  format: ExportFormat,
): string {
  const slug = kind
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  const span = firstDay === lastDay ? firstDay : `${firstDay}-au-${lastDay}`;
  return `pharvo-${slug}-${span}.${format}`;
}
