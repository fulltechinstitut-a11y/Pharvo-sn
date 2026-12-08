import { describe, expect, it } from 'vitest';
import { assertCounterOperation, operationEnvelopeSchema } from './operation';

const base = {
  id: '6f1c1f8e-2c7a-4f5e-9a51-0d3b8f2b7c11',
  tenantId: '0b9f4a3e-6a2d-4a8c-9e1f-2f6d7c8b9a10',
  type: 'sale.cancel',
  authorId: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
  deviceId: '9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f',
  cashSessionId: null,
  localTs: '2026-12-08T10:00:00.000Z',
  amountXof: -2500,
  linkedOperationId: null,
  reason: null,
  payload: {},
};

describe('operation envelope', () => {
  it('valide une enveloppe correcte', () => {
    expect(operationEnvelopeSchema.parse(base).id).toBe(base.id);
  });
  it('refuse un montant non entier', () => {
    expect(operationEnvelopeSchema.safeParse({ ...base, amountXof: 10.2 }).success).toBe(false);
  });
  it('exige lien et motif pour une contre-opération', () => {
    expect(() => assertCounterOperation(base)).toThrow();
    expect(() =>
      assertCounterOperation({ ...base, linkedOperationId: base.id, reason: 'Erreur de produit' }),
    ).not.toThrow();
  });
});
