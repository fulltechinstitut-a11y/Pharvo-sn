import { describe, expect, it } from 'vitest';
import {
  cashGap,
  closeCashSessionSchema,
  electronicGaps,
  expectedElectronic,
  nonZeroGaps,
  countTotal,
  expectedCash,
  openCashSessionSchema,
  posSettingsSchema,
} from './cash';

const id = '11111111-1111-4111-8111-111111111111';

describe('caisse : comptage par coupure', () => {
  it('additionne billets et pièces, le 500 en billet et en pièce', () => {
    expect(countTotal({ b10000: 2, b500: 1, p500: 3, p25: 2 })).toBe(22_050);
    expect(countTotal({})).toBe(0);
  });
});

describe('caisse : ouverture', () => {
  it('accepte un total seul', () => {
    const r = openCashSessionSchema.parse({ clientSessionId: id, drawerId: id, floatXof: 25_000 });
    expect(r.count).toBeNull();
  });
  it('accepte un détail qui correspond au total', () => {
    const r = openCashSessionSchema.safeParse({
      clientSessionId: id,
      drawerId: id,
      floatXof: 15_000,
      count: { b10000: 1, b5000: 1 },
    });
    expect(r.success).toBe(true);
  });
  it('refuse un détail différent du total', () => {
    const r = openCashSessionSchema.safeParse({
      clientSessionId: id,
      drawerId: id,
      floatXof: 20_000,
      count: { b10000: 1 },
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toBe('Le détail par coupure fait 10000 F, pas 20000 F');
  });
  it('refuse un montant négatif, décimal ou démesuré', () => {
    for (const floatXof of [-1, 10.5, 60_000_000]) {
      expect(
        openCashSessionSchema.safeParse({ clientSessionId: id, drawerId: id, floatXof }).success,
      ).toBe(false);
    }
  });
});

describe('caisse : fonds théorique et écart', () => {
  it('applique la formule de référence', () => {
    expect(expectedCash({ openingFloatXof: 20_000, cashSalesXof: 7_500 })).toBe(27_500);
    expect(
      expectedCash({
        openingFloatXof: 20_000,
        cashSalesXof: 7_500,
        authorizedInXof: 1_000,
        cashRefundsXof: 500,
        authorizedOutXof: 2_000,
        depositsXof: 10_000,
      }),
    ).toBe(16_000);
  });
  it("l'écart est négatif quand il manque de l'argent", () => {
    expect(cashGap(27_000, 27_500)).toBe(-500);
    expect(cashGap(27_500, 27_500)).toBe(0);
  });
  it('la fermeture vérifie aussi le détail', () => {
    expect(
      closeCashSessionSchema.safeParse({ countedXof: 5_000, count: { b5000: 1 } }).success,
    ).toBe(true);
    expect(
      closeCashSessionSchema.safeParse({ countedXof: 5_000, count: { b2000: 1 } }).success,
    ).toBe(false);
  });
});

describe('réglages du poste', () => {
  it('borne le délai de verrouillage entre 1 et 60 minutes', () => {
    expect(posSettingsSchema.safeParse({ lockMinutes: 10 }).success).toBe(true);
    expect(posSettingsSchema.safeParse({ lockMinutes: 0 }).success).toBe(false);
    expect(posSettingsSchema.safeParse({ lockMinutes: 61 }).success).toBe(false);
  });
});

describe('rapprochement des paiements électroniques', () => {
  it('attend ventes + remboursements par moyen, et calcule l’écart', () => {
    const expected = expectedElectronic(
      { cash: 5_000, wave: 3_000, card: 1_000 },
      { wave: 500, orange_money: 2_000 },
    );
    expect(expected).toEqual({ wave: 3_500, orange_money: 2_000, card: 1_000 });
    const gaps = electronicGaps({ wave: 3_000, orange_money: 2_000, card: 1_000 }, expected);
    expect(gaps).toEqual({ wave: -500, orange_money: 0, card: 0 });
    expect(nonZeroGaps(gaps)).toEqual({ wave: -500 });
    expect(nonZeroGaps({ wave: 0, orange_money: 0, card: 0 })).toBeNull();
  });

  it('accepte la fermeture sans déclaration, ou avec les trois montants', () => {
    expect(closeCashSessionSchema.parse({ countedXof: 0 }).electronic).toBeNull();
    expect(
      closeCashSessionSchema.safeParse({
        countedXof: 0,
        electronic: { wave: 1, orange_money: 0, card: 0 },
      }).success,
    ).toBe(true);
    expect(
      closeCashSessionSchema.safeParse({ countedXof: 0, electronic: { wave: 1 } }).success,
    ).toBe(false);
  });
});
