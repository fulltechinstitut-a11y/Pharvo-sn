import { describe, expect, it } from 'vitest';
import {
  annualMonthlyEquivalent,
  annualSaving,
  COMPARISON,
  formatXof,
  freeMonths,
  PLANS,
} from './pricing';

describe('grille tarifaire', () => {
  it('reprend les prix officiels', () => {
    expect(PLANS.map((p) => [p.name, p.monthlyXof, p.annualXof, p.seats])).toEqual([
      ['COMPTOIR', 12_500, 125_000, 2],
      ['DISPENSATION', 24_900, 249_000, 4],
      ['GARDE', 39_900, 399_000, 10],
      ['RÉSEAU', null, null, null],
    ]);
    expect(PLANS.filter((p) => p.recommended).map((p) => p.id)).toEqual(['dispensation']);
  });

  it('l’annuel vaut dix mensualités : deux mois offerts', () => {
    for (const p of PLANS.slice(0, 3)) {
      expect(p.annualXof).toBe(p.monthlyXof! * 10);
      expect(freeMonths(p)).toBe(2);
    }
    expect(annualSaving(PLANS[0]!)).toBe(25_000);
    expect(annualSaving(PLANS[1]!)).toBe(49_800);
    expect(annualSaving(PLANS[2]!)).toBe(79_800);
    expect(annualSaving(PLANS[3]!)).toBeNull();
    expect(annualMonthlyEquivalent(PLANS[0]!)).toBe(10_417);
  });

  it('formate les montants en francs CFA', () => {
    expect(formatXof(12_500)).toBe('12 500 F');
    expect(formatXof(399_000)).toBe('399 000 F');
  });

  it('le tableau de comparaison a une valeur par forfait', () => {
    for (const row of COMPARISON) expect(row.values).toHaveLength(PLANS.length);
  });
});
