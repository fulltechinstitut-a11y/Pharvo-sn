import { describe, expect, it } from 'vitest';
import {
  cashMovementInputSchema,
  cashMovementNeedsApproval,
  cashMovementSettingsOf,
  DEFAULT_CASH_MOVEMENT_SETTINGS,
} from './cash-movements';
import { expectedCash } from './cash';

const id = '6f1b6c64-7a52-4a2a-9a39-3d0c2b0a1e11';

describe('mouvements de caisse', () => {
  it('ne demande une seconde validation que pour une sortie ou un dépôt au-delà du seuil', () => {
    expect(cashMovementNeedsApproval('in', 1_000_000, 5_000)).toBe(false);
    expect(cashMovementNeedsApproval('out', 5_000, 5_000)).toBe(false);
    expect(cashMovementNeedsApproval('out', 5_001, 5_000)).toBe(true);
    expect(cashMovementNeedsApproval('deposit', 20_000, 5_000)).toBe(true);
  });

  it('exige un commentaire pour le motif « Autre » et un montant entier positif', () => {
    const base = { clientMovementId: id, kind: 'out', amountXof: 2_000, reason: 'Autre' };
    expect(cashMovementInputSchema.safeParse(base).success).toBe(false);
    expect(cashMovementInputSchema.safeParse({ ...base, comment: 'Taxi livraison' }).success).toBe(
      true,
    );
    expect(
      cashMovementInputSchema.safeParse({ ...base, reason: 'Petite dépense', amountXof: 0 })
        .success,
    ).toBe(false);
    expect(
      cashMovementInputSchema.safeParse({ ...base, reason: 'Petite dépense', amountXof: 99.5 })
        .success,
    ).toBe(false);
  });

  it('complète des réglages partiels par les valeurs par défaut', () => {
    const s = cashMovementSettingsOf({ outAboveXof: 10_000, reasons: { in: ['Apport'] } });
    expect(s.outAboveXof).toBe(10_000);
    expect(s.reasons.in).toEqual(['Apport']);
    expect(s.reasons.out).toEqual(DEFAULT_CASH_MOVEMENT_SETTINGS.reasons.out);
    expect(cashMovementSettingsOf({ outAboveXof: -1 })).toEqual(DEFAULT_CASH_MOVEMENT_SETTINGS);
  });

  it('entre dans le fonds théorique', () => {
    expect(
      expectedCash({
        openingFloatXof: 10_000,
        cashSalesXof: 5_000,
        authorizedInXof: 2_000,
        authorizedOutXof: 1_500,
        depositsXof: 8_000,
      }),
    ).toBe(7_500);
  });
});
