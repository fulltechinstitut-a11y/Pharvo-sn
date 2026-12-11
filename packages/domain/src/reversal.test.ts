import { describe, expect, it } from 'vitest';
import {
  allocateRefund,
  planReversal,
  reversalRequestSchema,
  reversalSettingsOf,
  type ReversibleLine,
} from './reversal';

const sale: ReversibleLine[] = [
  { lineNo: 1, productName: 'Doliprane', quantity: 2, unitPriceXof: 1_000, reversedQuantity: 0 },
  { lineNo: 2, productName: 'Sirop', quantity: 1, unitPriceXof: 3_500, reversedQuantity: 0 },
];
const id = '11111111-1111-4111-8111-111111111111';

describe('annulations et retours (ADR-0018)', () => {
  it('annule tout le ticket, ou rend une partie sans dépasser ce qui reste', () => {
    expect(planReversal('cancel', sale, undefined).totalXof).toBe(5_500);
    expect(planReversal('return', sale, [{ lineNo: 1, quantity: 1 }])).toEqual({
      lines: [{ lineNo: 1, productName: 'Doliprane', quantity: 1, amountXof: 1_000 }],
      totalXof: 1_000,
    });
    const partly = sale.map((l) => (l.lineNo === 1 ? { ...l, reversedQuantity: 1 } : l));
    expect(() => planReversal('return', partly, [{ lineNo: 1, quantity: 2 }])).toThrow(/1 au plus/);
    expect(() => planReversal('cancel', partly, undefined)).toThrow(/déjà été rendue/);
    expect(() => planReversal('return', sale, [{ lineNo: 9, quantity: 1 }])).toThrow(/absente/);
  });

  it('rembourse par le même moyen, la dette d’abord, sans dépasser ce qui a été payé', () => {
    expect(allocateRefund(5_000, { cash: 2_000, wave: 4_000, credit: 1_000 })).toEqual({
      credit: 1_000,
      cash: 2_000,
      wave: 2_000,
    });
    expect(() => allocateRefund(5_000, { cash: 1_000 })).toThrow(/dépasse/);
  });

  it('impose les lignes pour un retour et un commentaire pour le motif « Autre »', () => {
    const base = { clientRequestId: id, reason: 'Erreur de saisie' };
    expect(reversalRequestSchema.safeParse({ ...base, kind: 'cancel' }).success).toBe(true);
    expect(reversalRequestSchema.safeParse({ ...base, kind: 'return' }).success).toBe(false);
    expect(
      reversalRequestSchema.safeParse({ ...base, kind: 'cancel', reason: 'Autre' }).success,
    ).toBe(false);
    expect(
      reversalRequestSchema.safeParse({
        ...base,
        kind: 'cancel',
        reason: 'Autre',
        comment: 'Doublon',
      }).success,
    ).toBe(true);
  });

  it('complète les réglages manquants par les valeurs par défaut', () => {
    expect(reversalSettingsOf({ windowDays: 3 })).toMatchObject({
      windowDays: 3,
      secondApprovalAboveXof: 10_000,
    });
    expect(reversalSettingsOf({ windowDays: 0 }).windowDays).toBe(7);
  });
});
