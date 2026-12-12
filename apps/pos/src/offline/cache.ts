import { ApiError, get } from '../api';
import type { SellableProduct } from '../Sale';
import { kv } from './store';

/**
 * Données gardées sur le poste pour continuer sans Internet (ADR-0023) : catalogue et stock du
 * dernier chargement, droits, réglages et caisse ouverte de chaque personne.
 */

export const isNetworkError = (e: unknown) => e instanceof ApiError && e.code === 'network';

/** Lit en ligne et garde une copie ; sans Internet, rend la dernière copie gardée. */
export async function cachedGet<T>(path: string, cacheKey: string): Promise<T> {
  try {
    const value = await get<T>(path);
    await kv.set(cacheKey, value ?? null);
    return value;
  } catch (e) {
    if (!isNetworkError(e)) throw e;
    const kept = await kv.get<T>(cacheKey);
    if (kept === undefined) throw e;
    return kept;
  }
}

interface CatalogSnapshot {
  at: string;
  products: SellableProduct[];
}

const CATALOG = 'catalog';
const PAGE = 500;

/** Recharge tout le catalogue actif (produits, prix, codes-barres, stock vendable). */
export async function refreshCatalog(): Promise<void> {
  const products: SellableProduct[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await get<SellableProduct[]>(`/catalog/products?limit=${PAGE}&offset=${offset}`);
    products.push(...page);
    if (page.length < PAGE) break;
  }
  await kv.set(CATALOG, { at: new Date().toISOString(), products } satisfies CatalogSnapshot);
}

export async function catalogSnapshot(): Promise<CatalogSnapshot | null> {
  return (await kv.get<CatalogSnapshot>(CATALOG)) ?? null;
}

const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

export async function searchLocal(term: string, limit = 8): Promise<SellableProduct[]> {
  const snap = await catalogSnapshot();
  const t = norm(term.trim());
  if (!snap || !t) return [];
  return snap.products
    .filter((p) => norm(p.name).includes(t) || p.barcodes.includes(term.trim()))
    .slice(0, limit);
}

export async function byBarcodeLocal(code: string): Promise<SellableProduct | null> {
  const snap = await catalogSnapshot();
  return snap?.products.find((p) => p.barcodes.includes(code.trim())) ?? null;
}

/** Après une vente hors-ligne : le stock local baisse aussitôt (les autres postes l'ignorent). */
export async function consumeLocalStock(
  lines: { productId: string; quantity: number }[],
): Promise<void> {
  const snap = await catalogSnapshot();
  if (!snap) return;
  const sold = new Map(lines.map((l) => [l.productId, l.quantity]));
  await kv.set(CATALOG, {
    ...snap,
    products: snap.products.map((p) =>
      sold.has(p.id)
        ? { ...p, stock: { ...p.stock, usable: Math.max(0, p.stock.usable - sold.get(p.id)!) } }
        : p,
    ),
  });
}
