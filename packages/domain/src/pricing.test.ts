import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PRICING_SETTINGS,
  discountAmount,
  discountedRefund,
  discountExceedsThresholds,
  priceChangeNeedsApproval,
  pricingSettingsOf,
  saleDiscountInputSchema,
} from './pricing';
import { saleInputSchema } from './sales';

describe('remise exceptionnelle', () => {
  it('calcule le montant en % (arrondi au franc) ou en F, et laisse un montant à payer', () => {
    expect(discountAmount(4_250, 'percent', 10)).toBe(425);
    expect(discountAmount(1_005, 'percent', 5)).toBe(50);
    expect(discountAmount(4_250, 'amount', 250)).toBe(250);
    expect(() => discountAmount(4_250, 'amount', 4_250)).toThrow(/montant à payer/);
    expect(() => discountAmount(5, 'percent', 1)).toThrow(/moins d’un franc/);
  });

  it('exige une seconde validation au-delà de 1 000 F ou de 10 % du ticket', () => {
    const s = DEFAULT_PRICING_SETTINGS;
    expect(discountExceedsThresholds(5_000, 500, s)).toBe(false);
    expect(discountExceedsThresholds(5_000, 501, s)).toBe(true); // > 10 %
    expect(discountExceedsThresholds(50_000, 1_000, s)).toBe(false);
    expect(discountExceedsThresholds(50_000, 1_001, s)).toBe(true); // > 1 000 F
  });

  it('valide la saisie : % au plus 99, « Autre » avec commentaire', () => {
    const base = { kind: 'percent', value: 10, reason: 'Client fidèle' };
    expect(saleDiscountInputSchema.safeParse(base).success).toBe(true);
    expect(saleDiscountInputSchema.safeParse({ ...base, value: 100 }).success).toBe(false);
    expect(saleDiscountInputSchema.safeParse({ ...base, reason: 'Autre' }).success).toBe(false);
    expect(
      saleDiscountInputSchema.safeParse({ ...base, reason: 'Autre', comment: 'Voisin' }).success,
    ).toBe(true);
    const sale = saleInputSchema.parse({
      clientSaleId: '9b2f1c3e-5d4a-4b6c-8e7f-0a1b2c3d4e5f',
      lines: [
        { productId: '1b2f1c3e-5d4a-4b6c-8e7f-0a1b2c3d4e5f', quantity: 1, unitPriceXof: 500 },
      ],
      payments: [{ method: 'cash', amountXof: 500 }],
    });
    expect(sale.discount).toBeNull();
  });

  it('rembourse un retour au prorata du net payé ; le dernier retour solde le ticket', () => {
    const sale = { grossXof: 3_000, netXof: 2_700 };
    expect(discountedRefund(1_000, sale, 2_700, false)).toBe(900);
    expect(discountedRefund(1_000, { grossXof: 3_000, netXof: 2_999 }, 2_999, false)).toBe(999);
    expect(discountedRefund(2_000, sale, 1_800, true)).toBe(1_800);
    expect(discountedRefund(600, { grossXof: 600, netXof: 600 }, 600, false)).toBe(600);
  });
});

describe('changement de prix', () => {
  it('au-delà de 10 % de variation, attend une seconde validation', () => {
    const s = DEFAULT_PRICING_SETTINGS;
    expect(priceChangeNeedsApproval(1_000, 1_100, s)).toBe(false);
    expect(priceChangeNeedsApproval(1_000, 1_101, s)).toBe(true);
    expect(priceChangeNeedsApproval(1_000, 899, s)).toBe(true);
    expect(priceChangeNeedsApproval(0, 100, s)).toBe(true);
  });

  it('complète les réglages enregistrés par les valeurs par défaut', () => {
    expect(pricingSettingsOf({ discountAbovePct: 5 })).toMatchObject({
      discountAbovePct: 5,
      discountAboveXof: 1_000,
      priceChangeAbovePct: 10,
    });
    expect(pricingSettingsOf({ discountAbovePct: 500 })).toEqual(DEFAULT_PRICING_SETTINGS);
  });
});
