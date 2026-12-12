import { describe, expect, it } from 'vitest';
import { exportFileName, exportMetadata, toCsv, type ExportTable } from './exports';

const META = exportMetadata({
  pharmacyName: 'Pharmacie du Plateau',
  authorName: 'Aminata Ba',
  extractedAt: '2026-12-12T15:04:00.000Z',
  firstDay: '2026-12-06',
  lastDay: '2026-12-12',
  filters: [{ label: 'Moyen de paiement', value: 'Wave' }],
  rowCount: 2,
});

describe('exports', () => {
  it('porte date d’extraction, auteur, période, filtres et nombre de lignes', () => {
    const m = Object.fromEntries(META.map((x) => [x.label, x.value]));
    expect(m['Date d’extraction']).toBe('12/12/2026 15:04');
    expect(m['Extrait par']).toBe('Aminata Ba');
    expect(m['Période']).toBe('Journées de caisse du 06/12/2026 au 12/12/2026');
    expect(m['Filtres appliqués']).toBe('Moyen de paiement : Wave');
    expect(m['Lignes']).toBe('2');
  });

  it('écrit un CSV pour Excel, sans injection de formule', () => {
    const t: ExportTable = {
      title: 'Investigation',
      columns: [
        { key: 'at', label: 'Date', type: 'datetime' },
        { key: 'label', label: 'Opération', type: 'text' },
        { key: 'amount', label: 'Montant (F CFA)', type: 'money' },
      ],
      rows: [
        { at: '2026-12-12T09:00:00.000Z', label: 'Vente; "spéciale"', amount: 1200 },
        { at: '2026-12-12T10:00:00.000Z', label: '=HYPERLINK("x")', amount: -600 },
      ],
      metadata: META,
    };
    const csv = toCsv(t);
    expect(csv.startsWith('﻿Investigation\r\n')).toBe(true);
    expect(csv).toContain('Extrait par;Aminata Ba');
    expect(csv).toContain('Date;Opération;Montant (F CFA)');
    expect(csv).toContain('12/12/2026 09:00;"Vente; ""spéciale""";1200');
    expect(csv).toContain(`'=HYPERLINK`);
    expect(csv).toContain(';-600');
  });

  it('nomme le fichier sans accents', () => {
    expect(exportFileName('Comparatif équipes', '2026-12-06', '2026-12-12', 'xlsx')).toBe(
      'pharvo-comparatif-equipes-2026-12-06-au-2026-12-12.xlsx',
    );
    expect(exportFileName('Indicateur', '2026-12-12', '2026-12-12', 'pdf')).toBe(
      'pharvo-indicateur-2026-12-12.pdf',
    );
  });
});
