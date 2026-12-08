import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

export const GENESIS_HASH = '0'.repeat(64);

/** Sérialisation JSON canonique (clés triées) pour un hachage stable. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/** hash(n) = SHA-256(hash(n-1) || JSON canonique de l'opération n). */
export function chainHash(prevHash: string, entry: unknown): string {
  return bytesToHex(sha256(utf8ToBytes(prevHash + canonicalJson(entry))));
}

export interface ChainedEntry<T> {
  entry: T;
  prevHash: string;
  hash: string;
}

/** Retourne l'index de la première entrée altérée, ou -1 si la chaîne est intègre. */
export function verifyChain<T>(chain: readonly ChainedEntry<T>[]): number {
  let prev = GENESIS_HASH;
  for (let i = 0; i < chain.length; i++) {
    const link = chain[i]!;
    if (link.prevHash !== prev || chainHash(prev, link.entry) !== link.hash) return i;
    prev = link.hash;
  }
  return -1;
}
