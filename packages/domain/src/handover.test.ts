import { describe, expect, it } from 'vitest';
import { dakarDayBounds, dayInputSchema, handoverOutcome, handoverSchema } from './handover';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const base = {
  clientHandoverId: A,
  clientSessionId: B,
  outgoing: { countedXof: 20_000 },
  incomingUser: { login: 'mame.faye', secret: '1234' },
  incoming: { countedXof: 20_000 },
};

describe('passation de caisse', () => {
  it('accepte deux comptes identiques sans commentaire', () => {
    expect(handoverSchema.safeParse(base).success).toBe(true);
  });

  it('exige une réserve expliquée si les comptes diffèrent', () => {
    const diff = { ...base, incoming: { countedXof: 19_500 } };
    const r = handoverSchema.safeParse(diff);
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toBe('Les deux comptes diffèrent : expliquez la réserve');
    expect(
      handoverSchema.safeParse({
        ...diff,
        incoming: { countedXof: 19_500, note: 'Billet de 500 manquant' },
      }).success,
    ).toBe(true);
  });

  it('vérifie le détail par coupure de chaque compte', () => {
    expect(
      handoverSchema.safeParse({ ...base, incoming: { countedXof: 20_000, count: { b10000: 1 } } })
        .success,
    ).toBe(false);
  });

  it('calcule l’écart du sortant et la réserve', () => {
    expect(handoverOutcome(21_000, 20_500, 20_500, null)).toEqual({
      outgoingGapXof: -500,
      countDifferenceXof: 0,
      status: 'accepted',
    });
    expect(handoverOutcome(21_000, 21_000, 20_000, 'Manque 1 000')).toEqual({
      outgoingGapXof: 0,
      countDifferenceXof: -1000,
      status: 'reserved',
    });
    expect(handoverOutcome(21_000, 21_000, 21_000, 'Billet suspect')).toMatchObject({
      status: 'reserved',
    });
  });

  it('borne une journée de Dakar', () => {
    const { from, to } = dakarDayBounds('2026-12-09');
    expect(from.toISOString()).toBe('2026-12-09T00:00:00.000Z');
    expect(to.toISOString()).toBe('2026-12-10T00:00:00.000Z');
    expect(dayInputSchema.safeParse('2026-13-01').success).toBe(false);
    expect(dayInputSchema.safeParse('2026-02-30').success).toBe(false);
  });
});
