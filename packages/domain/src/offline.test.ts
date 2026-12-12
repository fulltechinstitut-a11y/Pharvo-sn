import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  offlineSaleProblem,
  offlineSaleSchema,
  offlineRejectSchema,
  offlineSaleAmounts,
  stockShortage,
} from './offline';

const sale = (extra: Record<string, unknown> = {}) => ({
  userId: randomUUID(),
  clientCreatedAt: '2026-12-12T10:00:00.000Z',
  sale: {
    clientSaleId: randomUUID(),
    lines: [{ productId: randomUUID(), quantity: 2, unitPriceXof: 500 }],
    payments: [{ method: 'cash', amountXof: 1_000 }],
    ...extra,
  },
});

describe('vente hors-ligne', () => {
  it('accepte une vente simple', () => {
    expect(offlineSaleSchema.safeParse(sale()).success).toBe(true);
  });

  it('refuse ordonnance, crédit et remise validée par une autre personne', () => {
    expect(
      offlineSaleSchema.safeParse(sale({ prescription: { reference: null, approver: null } }))
        .success,
    ).toBe(false);
    expect(offlineSaleSchema.safeParse(sale({ customerId: randomUUID() })).success).toBe(false);
    expect(
      offlineSaleSchema.safeParse(
        sale({
          discount: {
            kind: 'amount',
            value: 100,
            reason: 'Arrondi',
            approver: { login: 'awa', secret: '1234' },
          },
        }),
      ).success,
    ).toBe(false);
  });

  it('explique pourquoi une vente ne se fait pas hors-ligne', () => {
    expect(
      offlineSaleProblem({ prescription: false, credit: false, discountApproval: false }),
    ).toBe(null);
    expect(
      offlineSaleProblem({ prescription: true, credit: false, discountApproval: false }),
    ).toMatch(/ordonnance/);
  });
});

describe('résolution des ventes hors-ligne', () => {
  it('sépare le total encaissé et sa part en espèces', () => {
    expect(
      offlineSaleAmounts([
        { method: 'cash', amountXof: 1_500 },
        { method: 'wave', amountXof: 2_000 },
      ]),
    ).toEqual({ totalXof: 3_500, cashXof: 1_500 });
  });

  it('calcule le manque de stock à couvrir', () => {
    expect(stockShortage(3, 1)).toBe(2);
    expect(stockShortage(2, 5)).toBe(0);
    expect(stockShortage(2, -1)).toBe(2);
  });

  it('exige un motif pour rejeter', () => {
    expect(offlineRejectSchema.safeParse({ reason: ' ' }).success).toBe(false);
    expect(offlineRejectSchema.parse({ reason: ' Client remboursé ' }).reason).toBe(
      'Client remboursé',
    );
  });
});
