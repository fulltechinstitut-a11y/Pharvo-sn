import { describe, expect, it } from 'vitest';
import {
  cashDayBounds,
  cashDayOf,
  relayDue,
  shiftPeriods,
  shiftsSchema,
  type Shift,
} from './shifts';

const shifts = shiftsSchema.parse([
  { name: 'Matin', start: '08:00' },
  { name: 'Soir', start: '16:00' },
  { name: 'Nuit', start: '00:00', days: [5, 6] },
]) as Shift[];

describe('shifts et heures de relais', () => {
  it('exige des shifts dans l’ordre de la journée, aux noms distincts', () => {
    expect(shiftsSchema.safeParse(shifts).success).toBe(true);
    const r = shiftsSchema.safeParse([
      { name: 'Matin', start: '08:00' },
      { name: 'Nuit', start: '00:00' },
      { name: 'Soir', start: '16:00' },
    ]);
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toContain('ordre de la journée');
    expect(
      shiftsSchema.safeParse([
        { name: 'Jour', start: '08:00' },
        { name: 'jour', start: '20:00' },
      ]).success,
    ).toBe(false);
    expect(shiftsSchema.safeParse([{ name: 'A', start: '24:00' }]).success).toBe(false);
  });

  it('fait commencer la journée de caisse au premier relais', () => {
    expect(cashDayBounds('2026-12-11', shifts)).toEqual({
      from: new Date('2026-12-11T08:00:00Z'),
      to: new Date('2026-12-12T08:00:00Z'),
    });
    expect(cashDayBounds('2026-12-11', [])).toEqual({
      from: new Date('2026-12-11T00:00:00Z'),
      to: new Date('2026-12-12T00:00:00Z'),
    });
    // 3 h du matin : encore la journée de la veille.
    expect(cashDayOf(new Date('2026-12-12T03:00:00Z'), shifts)).toBe('2026-12-11');
    expect(cashDayOf(new Date('2026-12-12T09:00:00Z'), shifts)).toBe('2026-12-12');
  });

  it('découpe la journée par shift, la nuit finissant au relais du matin', () => {
    expect(
      shiftPeriods('2026-12-11', shifts).map((p) => [
        p.name,
        p.from.toISOString(),
        p.to.toISOString(),
      ]),
    ).toEqual([
      ['Matin', '2026-12-11T08:00:00.000Z', '2026-12-11T16:00:00.000Z'],
      ['Soir', '2026-12-11T16:00:00.000Z', '2026-12-12T00:00:00.000Z'],
      ['Nuit', '2026-12-12T00:00:00.000Z', '2026-12-12T08:00:00.000Z'],
    ]);
  });

  it('rappelle la relève dans le quart d’heure, les jours de présence seulement', () => {
    // Vendredi 11 décembre 2026.
    expect(relayDue(new Date('2026-12-11T16:05:00Z'), shifts)?.shift.name).toBe('Soir');
    expect(relayDue(new Date('2026-12-11T16:20:00Z'), shifts)).toBeNull();
    expect(relayDue(new Date('2026-12-11T00:03:00Z'), shifts)?.shift.name).toBe('Nuit');
    // Jeudi : pas de nuit.
    expect(relayDue(new Date('2026-12-10T00:03:00Z'), shifts)).toBeNull();
  });
});
