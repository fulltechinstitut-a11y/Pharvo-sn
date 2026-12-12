import { describe, expect, it } from 'vitest';
import {
  INVESTIGATION_PRESETS,
  INVESTIGATION_PRESET_TYPES,
  investigationDays,
  investigationQuerySchema,
  searchKind,
} from './investigation';

describe('investigation', () => {
  it('cherche par défaut sur les 7 dernières journées, 92 au plus', () => {
    expect(investigationDays({}, '2026-12-12')).toEqual({
      firstDay: '2026-12-06',
      lastDay: '2026-12-12',
    });
    expect(
      investigationDays({ firstDay: '2026-09-12', lastDay: '2026-12-12' }, '2026-12-12'),
    ).toEqual({
      firstDay: '2026-09-12',
      lastDay: '2026-12-12',
    });
    expect(investigationDays({ firstDay: '2026-09-11', lastDay: '2026-12-12' }, 'x')).toEqual({
      error: 'Cherchez sur 92 journées au plus',
    });
    expect(
      investigationDays({ firstDay: '2026-12-12', lastDay: '2026-12-11' }, 'x'),
    ).toHaveProperty('error');
  });

  it('devine ce que vise la recherche libre', () => {
    expect(searchKind('12')).toBe('number');
    expect(searchKind('1 200')).toBe('number');
    expect(searchKind('Ibou')).toBe('text');
    expect(searchKind('0b6d0f2e-1c2a-4b0e-9a3e-2f1d4c5b6a7e')).toBe('id');
  });

  it('valide les filtres et ignore les champs vides', () => {
    const q = investigationQuerySchema.parse({ firstDay: '', method: 'wave', fromTime: '22:00' });
    expect(q).toEqual({ method: 'wave', fromTime: '22:00' });
    expect(investigationQuerySchema.safeParse({ fromTime: '25:00' }).success).toBe(false);
    expect(investigationQuerySchema.safeParse({ preset: 'inconnu' }).success).toBe(false);
  });

  it('chaque raccourci couvre au moins un type d’opération', () => {
    for (const p of INVESTIGATION_PRESETS)
      expect(INVESTIGATION_PRESET_TYPES[p].length).toBeGreaterThan(0);
  });
});
