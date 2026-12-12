import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { exportCellText, toCsv, type ExportFormat, type ExportTable } from '@pharvo/domain';

/**
 * Rendu des exports (ADR-0027) : CSV pour Excel en français, vrai classeur .xlsx (onglet de
 * données typé + onglet « Métadonnées »), PDF A4 paysage avec les métadonnées en tête.
 */
export async function renderExport(t: ExportTable, format: ExportFormat): Promise<Buffer> {
  if (format === 'csv') return Buffer.from(toCsv(t), 'utf8');
  if (format === 'xlsx') return renderXlsx(t);
  return renderPdf(t);
}

/** Neutralise une cellule texte qui serait lue comme une formule. */
const safeText = (s: string) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);

async function renderXlsx(t: ExportTable): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'PHARVO';
  const data = wb.addWorksheet('Données', { views: [{ state: 'frozen', ySplit: 1 }] });
  data.columns = t.columns.map((c) => ({
    header: c.label,
    key: c.key,
    width: c.type === 'text' ? 32 : c.type === 'datetime' ? 18 : 14,
    style:
      c.type === 'money' || c.type === 'number'
        ? { numFmt: '#,##0' }
        : c.type === 'datetime'
          ? { numFmt: 'dd/mm/yyyy hh:mm' }
          : {},
  }));
  data.getRow(1).font = { bold: true };
  for (const r of t.rows) {
    data.addRow(
      Object.fromEntries(
        t.columns.map((c) => {
          const v = r[c.key] ?? null;
          if (v === null) return [c.key, null];
          if (c.type === 'datetime') {
            // Excel n'a pas de fuseau : on écrit l'heure de Dakar (UTC+0) telle quelle.
            return [c.key, new Date(String(v))];
          }
          if (c.type === 'money' || c.type === 'number') return [c.key, Number(v)];
          return [c.key, safeText(String(v))];
        }),
      ),
    );
  }
  const meta = wb.addWorksheet('Métadonnées');
  meta.columns = [
    { header: 'Rapport', key: 'label', width: 24 },
    { header: t.title, key: 'value', width: 80 },
  ];
  meta.getRow(1).font = { bold: true };
  for (const m of t.metadata) meta.addRow({ label: m.label, value: safeText(m.value) });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Les polices standard du PDF ne couvrent que le jeu Windows-1252 : on remplace le reste. */
const NARROW_SPACES = [0x202f, 0x00a0].map((c) => String.fromCharCode(c));
const KEEP = new Set([0x20ac, 0x2026, 0x2013, 0x2014]); // € … – —

const pdfText = (s: string) => {
  let t = s;
  for (const sp of NARROW_SPACES) t = t.split(sp).join(' ');
  t = t
    .split(String.fromCharCode(0x2192))
    .join('->')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"');
  return [...t]
    .map((ch) => {
      const c = ch.codePointAt(0)!;
      const ok = c === 9 || c === 10 || c === 13 || (c >= 32 && c <= 126) || (c >= 160 && c <= 255);
      return ok || KEEP.has(c) ? ch : '?';
    })
    .join('');
};

const money = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });

function renderPdf(t: ExportTable): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36, bufferPages: true });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;
    const bottom = doc.page.height - doc.page.margins.bottom - 14;

    doc.font('Helvetica-Bold').fontSize(14).text(pdfText(t.title), left, doc.y);
    doc.moveDown(0.4);
    doc.fontSize(8.5);
    for (const m of t.metadata) {
      doc.font('Helvetica-Bold').text(`${pdfText(m.label)} : `, { continued: true });
      doc.font('Helvetica').text(pdfText(m.value));
    }
    doc.moveDown(0.6);

    // Largeurs : le texte prend la place, les nombres et dates gardent une colonne étroite.
    const weight = { text: 3, datetime: 1.3, money: 1.1, number: 0.8 } as const;
    const total = t.columns.reduce((s, c) => s + weight[c.type], 0);
    const widths = t.columns.map((c) => (width * weight[c.type]) / total);
    const cell = (c: (typeof t.columns)[number], v: string | number | null) => {
      if (v === null || v === '') return '';
      if (c.type === 'money' || c.type === 'number') return money.format(Number(v));
      return exportCellText(c.type, v);
    };
    const drawRow = (values: string[], bold: boolean) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.5);
      const heights = values.map((v, i) =>
        doc.heightOfString(pdfText(v), { width: widths[i]! - 4 }),
      );
      const h = Math.max(10, ...heights) + 4;
      if (doc.y + h > bottom) {
        doc.addPage();
        doc.y = doc.page.margins.top;
        if (!bold)
          drawRow(
            t.columns.map((c) => c.label),
            true,
          );
      }
      const y = doc.y;
      let x = left;
      values.forEach((v, i) => {
        const c = t.columns[i]!;
        doc.text(pdfText(v), x + 2, y + 2, {
          width: widths[i]! - 4,
          align: c.type === 'money' || c.type === 'number' ? 'right' : 'left',
        });
        x += widths[i]!;
      });
      doc
        .moveTo(left, y + h)
        .lineTo(left + width, y + h)
        .lineWidth(bold ? 0.8 : 0.3)
        .strokeColor(bold ? '#334155' : '#cbd5e1')
        .stroke();
      doc.y = y + h;
    };
    drawRow(
      t.columns.map((c) => c.label),
      true,
    );
    for (const r of t.rows)
      drawRow(
        t.columns.map((c) => cell(c, r[c.key] ?? null)),
        false,
      );
    if (!t.rows.length)
      doc
        .font('Helvetica')
        .fontSize(9)
        .text('Aucune ligne.', left, doc.y + 6);

    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      // Pied de page dans la marge : sans cela, pdfkit ouvrirait une page de plus.
      doc.page.margins.bottom = 0;
      doc
        .font('Helvetica')
        .fontSize(7)
        .fillColor('#64748b')
        .text(
          pdfText(`PHARVO · ${t.title} · page ${i + 1} / ${range.count}`),
          left,
          doc.page.height - 30,
          { width, align: 'right', lineBreak: false },
        );
    }
    doc.end();
  });
}
