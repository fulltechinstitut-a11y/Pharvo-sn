import { describe, expect, it } from 'vitest';
import {
  dakarToday,
  daysUntilExpiry,
  expiryStatus,
  isValidGtin,
  MANUAL_MOVEMENT_TYPES,
  pickFefo,
  productInputSchema,
  quantityMatchesDirection,
} from './stock';

describe('mouvements typés', () => {
  it('impose le sens de chaque type', () => {
    expect(quantityMatchesDirection('opening', 10)).toBe(true);
    expect(quantityMatchesDirection('opening', -1)).toBe(false);
    expect(quantityMatchesDirection('breakage', -2)).toBe(true);
    expect(quantityMatchesDirection('breakage', 2)).toBe(false);
    expect(quantityMatchesDirection('adjustment', -3)).toBe(true);
    expect(quantityMatchesDirection('adjustment', 3)).toBe(true);
    expect(quantityMatchesDirection('adjustment', 0)).toBe(false);
    expect(quantityMatchesDirection('adjustment', 1.5)).toBe(false);
  });

  it('ne laisse saisir à la main que reprise, casse, péremption et régularisation', () => {
    expect([...MANUAL_MOVEMENT_TYPES].sort()).toEqual(
      ['adjustment', 'breakage', 'expiry', 'opening'].sort(),
    );
  });
});

describe('péremption', () => {
  it('un lot reste utilisable jusqu’à sa date incluse', () => {
    expect(daysUntilExpiry('2027-01-31', '2027-01-31')).toBe(0);
    expect(expiryStatus('2027-01-31', '2027-01-31')).toBe('soon');
    expect(expiryStatus('2027-01-31', '2027-02-01')).toBe('expired');
    expect(expiryStatus('2027-12-31', '2027-01-01')).toBe('ok');
    expect(expiryStatus('2027-03-01', '2027-01-01', 90)).toBe('soon');
  });

  it('calcule la date du jour à l’heure de Dakar', () => {
    expect(dakarToday(new Date('2026-12-31T23:30:00Z'))).toBe('2026-12-31');
  });
});

describe('FEFO', () => {
  const lots = [
    { lotId: 'b', expiresOn: '2027-06-30', quantity: 5 },
    { lotId: 'a', expiresOn: '2027-03-31', quantity: 2 },
    { lotId: 'x', expiresOn: '2026-12-01', quantity: 50 },
    { lotId: 'c', expiresOn: '2028-01-31', quantity: 0 },
  ];

  it('sert le lot qui périme en premier et écarte les lots périmés', () => {
    expect(pickFefo(lots, 4, '2027-01-15')).toEqual([
      { lotId: 'a', quantity: 2 },
      { lotId: 'b', quantity: 2 },
    ]);
  });

  it('refuse si le stock utilisable ne suffit pas', () => {
    expect(pickFefo(lots, 8, '2027-01-15')).toBeNull();
    expect(pickFefo(lots, 0, '2027-01-15')).toBeNull();
  });
});

describe('saisie du catalogue', () => {
  it('vérifie la clé des codes GTIN', () => {
    expect(isValidGtin('4006381333931')).toBe(true);
    expect(isValidGtin('4006381333932')).toBe(false);
    expect(isValidGtin('ABC123')).toBe(false);
  });

  it('refuse un prix non entier et applique les valeurs par défaut', () => {
    expect(productInputSchema.safeParse({ name: 'Doliprane', salePriceXof: 1250.5 }).success).toBe(
      false,
    );
    const ok = productInputSchema.parse({ name: 'Doliprane 500 mg', salePriceXof: 1250 });
    expect(ok.minStock).toBe(0);
    expect(ok.regulatory.prescriptionRequired).toBe(false);
  });
});
