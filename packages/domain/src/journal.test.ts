import { describe, expect, it } from 'vitest';
import { chainHash, GENESIS_HASH } from './hash-chain';
import { normalizeTimestamp, toJournalEntry } from './journal';
import type { OperationEnvelope } from './operation';

const op: OperationEnvelope = {
  id: '6f1c1f8e-2c7a-4f5e-9a51-0d3b8f2b7c11',
  tenantId: '0b9f4a3e-6a2d-4a8c-9e1f-2f6d7c8b9a10',
  type: 'sale.validated',
  authorId: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
  deviceId: '9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f',
  cashSessionId: null,
  localTs: '2026-12-08T10:00:00Z',
  amountXof: 2500,
  linkedOperationId: null,
  reason: null,
  payload: { lines: [{ sku: 'DOLI500', qty: 1 }] },
};

describe('journal entry', () => {
  it('normalise les horodatages à la milliseconde UTC', () => {
    expect(normalizeTimestamp('2026-12-08T11:00:00+01:00')).toBe('2026-12-08T10:00:00.000Z');
    expect(() => normalizeTimestamp('pas une date')).toThrow(RangeError);
  });

  it('donne le même hachage quel que soit le format de date d’entrée', () => {
    const a = toJournalEntry(op, 1, '2026-12-08T10:00:01Z');
    const b = toJournalEntry(
      { ...op, localTs: '2026-12-08T10:00:00.000Z' },
      1,
      new Date('2026-12-08T10:00:01.000Z'),
    );
    expect(chainHash(GENESIS_HASH, a)).toBe(chainHash(GENESIS_HASH, b));
  });

  it('change de hachage si le rang change', () => {
    const ts = '2026-12-08T10:00:01Z';
    expect(chainHash(GENESIS_HASH, toJournalEntry(op, 1, ts))).not.toBe(
      chainHash(GENESIS_HASH, toJournalEntry(op, 2, ts)),
    );
  });
});
