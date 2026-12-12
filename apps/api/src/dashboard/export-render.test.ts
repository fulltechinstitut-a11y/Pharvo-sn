import ExcelJS from 'exceljs';
import { exportMetadata, type ExportTable } from '@pharvo/domain';
import { describe, expect, it } from 'vitest';
import { renderExport } from './export-render';

const table = (n: number): ExportTable => ({
  title: 'Investigation — Remises',
  columns: [
    { key: 'at', label: 'Date', type: 'datetime' },
    { key: 'label', label: 'Opération', type: 'text' },
    { key: 'amount', label: 'Montant (F CFA)', type: 'money' },
  ],
  rows: Array.from({ length: n }, (_, i) => ({
    at: new Date(Date.UTC(2026, 11, 12, 9, i % 60)).toISOString(),
    label: i === 0 ? '=1+1 Ticket → spécial' : `Ticket n° ${i + 1}`,
    amount: 1_200 + i,
  })),
  metadata: exportMetadata({
    pharmacyName: 'Pharmacie du Plateau',
    authorName: 'Aminata Ba',
    extractedAt: '2026-12-12T15:04:00.000Z',
    firstDay: '2026-12-06',
    lastDay: '2026-12-12',
    filters: [{ label: 'Historique', value: 'Remises' }],
    rowCount: n,
  }),
});

describe('rendu des exports', () => {
  it('xlsx : données typées et onglet Métadonnées', async () => {
    const buf = await renderExport(table(3), 'xlsx');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const data = wb.getWorksheet('Données')!;
    expect(data.getRow(1).getCell(2).value).toBe('Opération');
    expect(data.getRow(2).getCell(2).value).toBe("'=1+1 Ticket → spécial");
    expect(data.getRow(2).getCell(3).value).toBe(1200);
    expect(data.getRow(2).getCell(1).value).toBeInstanceOf(Date);
    const meta = wb.getWorksheet('Métadonnées')!;
    const values = meta.getSheetValues().flat().map(String);
    expect(values).toContain('Extrait par');
    expect(values).toContain('Aminata Ba');
    expect(values).toContain('Historique : Remises');
  });

  it('pdf : document valide, paginé, avec métadonnées', async () => {
    const one = await renderExport(table(3), 'pdf');
    expect(one.subarray(0, 5).toString()).toBe('%PDF-');
    const many = await renderExport(table(200), 'pdf');
    const pages = (many.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
    expect(pages).toBeGreaterThan(3);
  });

  it('csv : métadonnées puis tableau', async () => {
    const csv = (await renderExport(table(1), 'csv')).toString('utf8');
    expect(csv).toContain('Date d’extraction;12/12/2026 15:04');
    expect(csv).toContain('Date;Opération;Montant (F CFA)');
  });
});
