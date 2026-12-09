import { describe, expect, it } from 'vitest';
import { checkPayments, saleInputSchema, saleTotal } from './sales';

const id = '11111111-1111-4111-8111-111111111111';

describe('vente au comptoir', () => {
  it('calcule le total en francs entiers', () => {
    expect(
      saleTotal([
        { quantity: 2, unitPriceXof: 1250 },
        { quantity: 1, unitPriceXof: 600 },
      ]),
    ).toBe(3100);
  });

  it('accepte un paiement en plusieurs moyens égal au total, et rend la monnaie sur les espèces', () => {
    const r = checkPayments(
      3100,
      [
        { method: 'cash', amountXof: 1100, reference: null },
        { method: 'wave', amountXof: 2000, reference: 'WV-123' },
      ],
      2000,
    );
    expect(r.problems).toEqual([]);
    expect(r.change).toBe(900);
  });

  it('refuse un paiement incomplet, en trop, en double ou sans référence', () => {
    expect(
      checkPayments(1000, [{ method: 'cash', amountXof: 900, reference: null }], null).problems,
    ).toEqual(['Il manque 100 F pour régler la vente']);
    expect(
      checkPayments(
        1000,
        [
          { method: 'wave', amountXof: 500, reference: null },
          { method: 'wave', amountXof: 600, reference: 'x' },
        ],
        null,
      ).problems,
    ).toEqual([
      'Un même moyen de paiement est saisi deux fois',
      'Référence Wave obligatoire',
      'Les paiements dépassent le total de 100 F',
    ]);
    expect(
      checkPayments(1000, [{ method: 'cash', amountXof: 1000, reference: null }], 500).problems,
    ).toEqual(['Les espèces remises sont inférieures à la part en espèces']);
  });

  it('valide la saisie et normalise les champs vides', () => {
    const parsed = saleInputSchema.parse({
      clientSaleId: id,
      lines: [{ productId: id, quantity: 1, unitPriceXof: 500 }],
      payments: [{ method: 'card', amountXof: 500, reference: '' }],
    });
    expect(parsed.payments[0]!.reference).toBeNull();
    expect(parsed.prescription).toBeNull();
    expect(saleInputSchema.safeParse({ clientSaleId: id, lines: [], payments: [] }).success).toBe(
      false,
    );
  });
});
