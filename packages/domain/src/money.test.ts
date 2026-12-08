import { describe, expect, it } from 'vitest';
import { formatXof, sumXof, xof } from './money';

describe('money (XOF)', () => {
  it('refuse les montants non entiers', () => {
    expect(() => xof(10.5)).toThrow(RangeError);
  });
  it('additionne sans perte', () => {
    expect(sumXof([xof(1500), xof(250), xof(-100)])).toBe(1650);
  });
  it('formate en francs CFA', () => {
    expect(formatXof(xof(12500))).toMatch(/12.500/);
  });
});
