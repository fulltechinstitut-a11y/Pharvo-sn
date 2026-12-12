import { describe, expect, it } from 'vitest';
import {
  correctedPayments,
  correctionLowersCash,
  paymentCorrectionInputSchema,
  paymentCorrectionSettingsOf,
  DEFAULT_PAYMENT_CORRECTION_SETTINGS,
} from './payment-corrections';

const base = {
  clientCorrectionId: '6f1b6c64-7a52-4a2a-9a39-3d0c2b0a1e11',
  fromMethod: 'cash',
  toMethod: 'wave',
  amountXof: 2_000,
  reference: 'WV-123',
  reason: 'Erreur de saisie du moyen',
};

describe('correction de moyen de paiement', () => {
  it('ne demande une validation sur place que si les espèces baissent', () => {
    expect(correctionLowersCash('cash', 'wave')).toBe(true);
    expect(correctionLowersCash('cash', 'card')).toBe(true);
    expect(correctionLowersCash('wave', 'cash')).toBe(false);
    expect(correctionLowersCash('card', 'orange_money')).toBe(false);
  });

  it('exige un autre moyen, la référence Wave / OM et un commentaire pour « Autre »', () => {
    expect(paymentCorrectionInputSchema.safeParse(base).success).toBe(true);
    expect(paymentCorrectionInputSchema.safeParse({ ...base, toMethod: 'cash' }).success).toBe(
      false,
    );
    expect(paymentCorrectionInputSchema.safeParse({ ...base, reference: undefined }).success).toBe(
      false,
    );
    expect(
      paymentCorrectionInputSchema.safeParse({ ...base, toMethod: 'card', reference: undefined })
        .success,
    ).toBe(true);
    expect(paymentCorrectionInputSchema.safeParse({ ...base, reason: 'Autre' }).success).toBe(
      false,
    );
    expect(paymentCorrectionInputSchema.safeParse({ ...base, toMethod: 'credit' }).success).toBe(
      false,
    );
  });

  it('applique les corrections au paiement d’origine', () => {
    expect(
      correctedPayments({ cash: 3_000, card: 1_000 }, [
        { fromMethod: 'cash', toMethod: 'wave', amountXof: 3_000 },
        { fromMethod: 'card', toMethod: 'cash', amountXof: 500 },
      ]),
    ).toEqual({ cash: 500, card: 500, wave: 3_000 });
  });

  it('complète les réglages par les valeurs par défaut', () => {
    expect(paymentCorrectionSettingsOf(null)).toEqual(DEFAULT_PAYMENT_CORRECTION_SETTINGS);
    expect(paymentCorrectionSettingsOf({ reasons: ['Erreur'] }).reasons).toEqual(['Erreur']);
  });
});
