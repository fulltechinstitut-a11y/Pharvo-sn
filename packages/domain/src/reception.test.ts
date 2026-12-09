import { describe, expect, it } from 'vitest';
import {
  hasGap,
  lineGaps,
  lineProblems,
  receptionInputSchema,
  receptionTotals,
  supplierInputSchema,
  supplierReturnInputSchema,
} from './reception';
import { productInputSchema, stockThresholdsProblem } from './stock';

const TODAY = '2026-12-09';
const SUPPLIER = '11111111-1111-4111-8111-111111111111';
const PRODUCT = '22222222-2222-4222-8222-222222222222';

describe('écarts de réception', () => {
  it('livraison conforme : tout entre en stock, aucun écart', () => {
    const g = lineGaps({ expectedQty: 10, receivedQty: 10, damagedQty: 0 });
    expect(g).toEqual({ accepted: 10, shortage: 0, surplus: 0, damaged: 0 });
    expect(hasGap(g)).toBe(false);
  });

  it('manquant, surplus et abîmés', () => {
    expect(lineGaps({ expectedQty: 10, receivedQty: 7, damagedQty: 2 })).toEqual({
      accepted: 5,
      shortage: 3,
      surplus: 0,
      damaged: 2,
    });
    expect(lineGaps({ expectedQty: 0, receivedQty: 4, damagedQty: 0 })).toEqual({
      accepted: 4,
      shortage: 0,
      surplus: 4,
      damaged: 0,
    });
  });

  it('les abîmés ne dépassent jamais le reçu dans le calcul', () => {
    expect(lineGaps({ expectedQty: 5, receivedQty: 2, damagedQty: 9 }).accepted).toBe(0);
  });

  it('totaux et valeur d’achat indicative', () => {
    const t = receptionTotals([
      { expectedQty: 10, receivedQty: 10, damagedQty: 0, purchasePriceXof: 800 },
      { expectedQty: 5, receivedQty: 4, damagedQty: 1, purchasePriceXof: null },
      { expectedQty: 3, receivedQty: 0, damagedQty: 0, purchasePriceXof: 100 },
    ]);
    expect(t).toMatchObject({
      lines: 3,
      expected: 18,
      received: 14,
      accepted: 13,
      damaged: 1,
      shortage: 4,
      linesWithGap: 2,
      acceptedValueXof: 8000,
      linesWithoutPrice: 1,
    });
  });
});

describe('contrôles avant validation', () => {
  const base = {
    expectedQty: 10,
    receivedQty: 10,
    damagedQty: 0,
    lotNumber: 'L1',
    expiresOn: '2027-06-30',
  };

  it('ligne complète : aucun problème', () => {
    expect(lineProblems(base, TODAY)).toEqual([]);
  });

  it('lot et péremption obligatoires dès qu’une quantité entre en stock', () => {
    expect(lineProblems({ ...base, lotNumber: null, expiresOn: null }, TODAY)).toEqual([
      'Numéro de lot manquant',
      'Date de péremption manquante',
    ]);
  });

  it('un produit attendu mais non livré n’exige ni lot ni date', () => {
    expect(
      lineProblems({ ...base, receivedQty: 0, lotNumber: null, expiresOn: null }, TODAY),
    ).toEqual([]);
  });

  it('refuse un lot périmé, accepte un lot qui expire aujourd’hui', () => {
    expect(lineProblems({ ...base, expiresOn: '2026-12-08' }, TODAY)).toContain(
      'Lot déjà périmé : il ne peut pas entrer en stock',
    );
    expect(lineProblems({ ...base, expiresOn: TODAY }, TODAY)).toEqual([]);
  });

  it('refuse plus d’abîmés que de reçus et les lignes vides', () => {
    expect(lineProblems({ ...base, damagedQty: 11 }, TODAY)).toContain(
      'La quantité abîmée dépasse la quantité reçue',
    );
    expect(
      lineProblems({ ...base, expectedQty: 0, receivedQty: 0, lotNumber: null }, TODAY),
    ).toEqual(['Ligne vide : ni attendu ni reçu']);
  });
});

describe('saisie', () => {
  it('fournisseur : champs facultatifs vides ramenés à null', () => {
    expect(
      supplierInputSchema.parse({ name: ' Laborex ', phone: '', email: '', notes: '  ' }),
    ).toEqual({ name: 'Laborex', phone: null, email: null, address: null, notes: null });
    expect(supplierInputSchema.safeParse({ name: 'X', email: 'pas-un-mail' }).success).toBe(false);
  });

  it('réception : quantités entières positives, date au bon format', () => {
    const ok = receptionInputSchema.parse({
      supplierId: SUPPLIER,
      deliveryRef: 'BL-2026-001',
      documentDate: TODAY,
      lines: [{ productId: PRODUCT, expectedQty: 10, receivedQty: 10 }],
    });
    expect(ok.lines[0]).toMatchObject({ damagedQty: 0, lotNumber: null, expiresOn: null });
    expect(
      receptionInputSchema.safeParse({
        supplierId: SUPPLIER,
        deliveryRef: 'BL',
        documentDate: '09/12/2026',
      }).success,
    ).toBe(false);
    expect(
      receptionInputSchema.safeParse({
        supplierId: SUPPLIER,
        deliveryRef: 'BL',
        documentDate: TODAY,
        lines: [{ productId: PRODUCT, expectedQty: -1, receivedQty: 1 }],
      }).success,
    ).toBe(false);
  });

  it('retour fournisseur : motif et quantité positive obligatoires', () => {
    const line = { lotId: PRODUCT, quantity: 2 };
    expect(
      supplierReturnInputSchema.safeParse({
        supplierId: SUPPLIER,
        reason: 'Lot rappelé',
        lines: [line],
      }).success,
    ).toBe(true);
    expect(
      supplierReturnInputSchema.safeParse({ supplierId: SUPPLIER, reason: '', lines: [line] })
        .success,
    ).toBe(false);
    expect(
      supplierReturnInputSchema.safeParse({
        supplierId: SUPPLIER,
        reason: 'Lot rappelé',
        lines: [{ ...line, quantity: -2 }],
      }).success,
    ).toBe(false);
  });

  it('seuils de stock : le maximum doit dépasser le minimum', () => {
    const p = productInputSchema.parse({ name: 'Doliprane', salePriceXof: 1250 });
    expect(p.maxStock).toBeNull();
    expect(stockThresholdsProblem({ minStock: 10, maxStock: null })).toBeNull();
    expect(stockThresholdsProblem({ minStock: 10, maxStock: 50 })).toBeNull();
    expect(stockThresholdsProblem({ minStock: 10, maxStock: 10 })).not.toBeNull();
  });
});
