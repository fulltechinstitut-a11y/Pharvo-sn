import { describe, expect, it } from 'vitest';
import { dashboardPeriod, INDICATOR_KEYS, INDICATORS, moneyCaveats } from './dashboard';

const shifts = [
  { name: 'Matin', start: '08:00', groupId: null, days: [] },
  { name: 'Nuit', start: '20:00', groupId: null, days: [] },
];

describe('tableau de bord', () => {
  it('compte en journées de caisse : jour, 7 journées, mois', () => {
    const d = dashboardPeriod('day', '2026-12-12', shifts);
    expect(d.from.toISOString()).toBe('2026-12-12T08:00:00.000Z');
    expect(d.to.toISOString()).toBe('2026-12-13T08:00:00.000Z');
    const w = dashboardPeriod('week', '2026-12-12', shifts);
    expect(w.firstDay).toBe('2026-12-06');
    expect(w.to.toISOString()).toBe('2026-12-13T08:00:00.000Z');
    const m = dashboardPeriod('month', '2026-02-12', []);
    expect([m.firstDay, m.lastDay]).toEqual(['2026-02-01', '2026-02-28']);
    expect(m.to.toISOString()).toBe('2026-03-01T00:00:00.000Z');
  });

  it('chaque indicateur a sa formule, sa source et son détail', () => {
    expect(INDICATOR_KEYS).toHaveLength(9);
    for (const k of INDICATOR_KEYS) {
      expect(INDICATORS[k].formula.length).toBeGreaterThan(10);
      expect(INDICATORS[k].source.length).toBeGreaterThan(5);
      expect(INDICATORS[k].drill.length).toBeGreaterThan(3);
    }
  });

  it('dit pourquoi un chiffre n’est pas définitif', () => {
    expect(moneyCaveats({ ongoing: false, offlinePending: 0, reversalRequests: 0 })).toEqual([]);
    expect(moneyCaveats({ ongoing: true, offlinePending: 2, reversalRequests: 1 })).toHaveLength(3);
  });
});
