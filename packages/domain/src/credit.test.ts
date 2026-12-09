import { describe, expect, it } from 'vitest';
import {
  creditAvailable,
  creditRepaymentSchema,
  customerInputSchema,
  exceedsLimit,
  isOverdue,
  oldestUnpaidAt,
} from './credit';
import { checkPayments } from './sales';

const ID = '7d3f0c1e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';

describe('crédit client', () => {
  it('valide une fiche client', () => {
    const ok = customerInputSchema.parse({ fullName: ' Awa Ndiaye ', phone: '77 123 45 67' });
    expect(ok).toEqual({
      fullName: 'Awa Ndiaye',
      phone: '77 123 45 67',
      address: null,
      idNumber: null,
    });
    expect(customerInputSchema.safeParse({ fullName: 'Awa', phone: '123' }).success).toBe(false);
    expect(customerInputSchema.safeParse({ fullName: 'Awa', phone: 'abc4567890' }).success).toBe(
      false,
    );
  });

  it('exige la référence Wave / Orange Money pour un remboursement', () => {
    const base = { clientRepaymentId: ID, amountXof: 1000, reference: null };
    expect(creditRepaymentSchema.safeParse({ ...base, method: 'cash' }).success).toBe(true);
    expect(creditRepaymentSchema.safeParse({ ...base, method: 'wave' }).success).toBe(false);
    expect(creditRepaymentSchema.safeParse({ ...base, method: 'credit' }).success).toBe(false);
  });

  it('calcule le crédit disponible et le dépassement', () => {
    expect(creditAvailable(25_000, 10_000)).toBe(15_000);
    expect(creditAvailable(0, 3_000)).toBe(0);
    expect(exceedsLimit(25_000, 10_000, 15_000)).toBe(false);
    expect(exceedsLimit(25_000, 10_000, 15_001)).toBe(true);
    expect(exceedsLimit(0, 0, 1)).toBe(true);
  });

  it('solde les dettes les plus anciennes en premier', () => {
    const debts = [
      { at: '2026-11-20T10:00:00Z', amountXof: 5_000 },
      { at: '2026-10-01T10:00:00Z', amountXof: 3_000 },
    ];
    expect(oldestUnpaidAt(debts, 0)).toBe('2026-10-01T10:00:00Z');
    expect(oldestUnpaidAt(debts, 3_000)).toBe('2026-11-20T10:00:00Z');
    expect(oldestUnpaidAt(debts, 7_999)).toBe('2026-11-20T10:00:00Z');
    expect(oldestUnpaidAt(debts, 8_000)).toBeNull();
  });

  it('signale un retard après le délai', () => {
    const at = new Date('2026-12-09T12:00:00Z');
    expect(isOverdue('2026-11-01T12:00:00Z', 30, at)).toBe(true);
    expect(isOverdue('2026-11-20T12:00:00Z', 30, at)).toBe(false);
    expect(isOverdue(null, 30, at)).toBe(false);
  });

  it('exige un client pour une part à crédit', () => {
    const pays = [
      { method: 'cash' as const, amountXof: 400, reference: null },
      { method: 'credit' as const, amountXof: 600, reference: null },
    ];
    expect(checkPayments(1000, pays, null).problems).toEqual([
      'Choisissez le client pour la part à crédit',
    ]);
    const r = checkPayments(1000, pays, 500, ID);
    expect(r.problems).toEqual([]);
    expect(r).toMatchObject({ credit: 600, cash: 400, change: 100 });
  });
});
