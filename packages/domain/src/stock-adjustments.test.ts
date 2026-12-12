import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STOCK_ADJUSTMENT_SETTINGS,
  movementNeedsReview,
  movementValueXof,
  stockAdjustmentSettingsOf,
} from './stock-adjustments';

describe('régularisation de stock', () => {
  it('soumet la régularisation et la casse, pas le retrait de lot périmé', () => {
    expect(movementNeedsReview('adjustment')).toBe(true);
    expect(movementNeedsReview('breakage')).toBe(true);
    expect(movementNeedsReview('expiry')).toBe(false);
    expect(movementNeedsReview('opening')).toBe(false);
  });

  it('valorise au prix de vente, dans les deux sens', () => {
    expect(
      movementValueXof([
        { quantity: -3, unitPriceXof: 2_500 },
        { quantity: 2, unitPriceXof: 1_000 },
      ]),
    ).toBe(9_500);
  });

  it('complète les réglages par les valeurs par défaut', () => {
    expect(stockAdjustmentSettingsOf(null)).toEqual(DEFAULT_STOCK_ADJUSTMENT_SETTINGS);
    expect(stockAdjustmentSettingsOf({ aboveXof: 5_000 })).toEqual({ aboveXof: 5_000 });
    expect(stockAdjustmentSettingsOf({ aboveXof: -1 })).toEqual(DEFAULT_STOCK_ADJUSTMENT_SETTINGS);
  });
});
