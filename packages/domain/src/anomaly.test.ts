import { describe, expect, it } from 'vitest';
import { anomalyNoteSchema, anomalyReason, canResolveAnomaly, opensAnomaly } from './anomaly';

const R = 'responsable';
const I = 'entrant';

describe('anomalies de caisse', () => {
  it("s'ouvre sur un écart ou une réserve, pas sur une caisse juste", () => {
    expect(opensAnomaly(0, false)).toBe(false);
    expect(opensAnomaly(-500, false)).toBe(true);
    expect(opensAnomaly(250, false)).toBe(true);
    expect(opensAnomaly(0, true)).toBe(true);
    expect(opensAnomaly(0, false, { wave: 0 })).toBe(false);
    expect(opensAnomaly(0, false, { wave: -1_000 })).toBe(true);
  });

  it('nomme le motif', () => {
    expect(anomalyReason(-500, false)).toBe('Manque en caisse');
    expect(anomalyReason(500, true)).toBe('Excédent en caisse et réserve de l’entrant');
    expect(anomalyReason(0, true)).toBe('Réserve de l’entrant');
    expect(anomalyReason(0, false, { wave: -500, card: 200 })).toBe('Écart Wave, Carte bancaire');
    expect(anomalyReason(-100, false, { orange_money: 100 })).toBe(
      'Manque en caisse et écart Orange Money',
    );
  });

  it('exige une explication', () => {
    expect(anomalyNoteSchema.safeParse({ note: '  ok ' }).success).toBe(false);
    expect(anomalyNoteSchema.safeParse({ note: 'Erreur de rendu' }).success).toBe(true);
  });

  it('interdit de clore une anomalie qui vous concerne, sauf au titulaire', () => {
    const a = { responsibleUserId: R, incomingUserId: I };
    const v = { isOwner: false, mayValidate: true };
    expect(canResolveAnomaly({ ...v, userId: 'autre' }, a)).toEqual({ ok: true });
    expect(canResolveAnomaly({ ...v, userId: R }, a)).toEqual({ ok: false, reason: 'self' });
    expect(canResolveAnomaly({ ...v, userId: I }, a)).toEqual({ ok: false, reason: 'self' });
    expect(canResolveAnomaly({ userId: 'x', isOwner: false, mayValidate: false }, a)).toEqual({
      ok: false,
      reason: 'no_permission',
    });
    expect(canResolveAnomaly({ userId: R, isOwner: true, mayValidate: false }, a)).toEqual({
      ok: true,
    });
  });
});
