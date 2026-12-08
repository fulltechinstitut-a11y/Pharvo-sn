import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  chainHash,
  GENESIS_HASH,
  verifyChain,
  type ChainedEntry,
} from './hash-chain';

function build(entries: object[]): ChainedEntry<object>[] {
  let prev = GENESIS_HASH;
  return entries.map((entry) => {
    const hash = chainHash(prev, entry);
    const link = { entry, prevHash: prev, hash };
    prev = hash;
    return link;
  });
}

describe('hash chain', () => {
  it('produit un JSON canonique indépendant de l’ordre des clés', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(
      canonicalJson({ a: { c: 3, d: 2 }, b: 1 }),
    );
  });
  it('valide une chaîne intègre', () => {
    expect(verifyChain(build([{ v: 1 }, { v: 2 }, { v: 3 }]))).toBe(-1);
  });
  it('détecte une altération', () => {
    const chain = build([{ v: 1 }, { v: 2 }, { v: 3 }]);
    chain[1] = { ...chain[1]!, entry: { v: 999 } };
    expect(verifyChain(chain)).toBe(1);
  });
});
