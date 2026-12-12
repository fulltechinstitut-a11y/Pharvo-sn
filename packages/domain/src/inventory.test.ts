import { describe, expect, it } from 'vitest';
import {
  inventoryAdjustment,
  inventoryOpenSchema,
  locationInZone,
  NO_LOCATION,
  normalizeLocation,
  zoneLabel,
  zonesOverlap,
} from './inventory';
import { productInputSchema } from './stock';

describe('inventaire', () => {
  it('normalise les emplacements et les zones', () => {
    expect(normalizeLocation('  Rayon   A ')).toBe('Rayon A');
    expect(normalizeLocation('   ')).toBeNull();
    expect(productInputSchema.parse({ name: 'Doliprane', salePriceXof: 1 }).location).toBeNull();
    expect(
      productInputSchema.parse({ name: 'Doliprane', salePriceXof: 1, location: ' Réserve ' })
        .location,
    ).toBe('Réserve');
    const z = inventoryOpenSchema.parse({
      label: 'Rayon A',
      locations: ['Rayon A', ' ', 'Rayon A'],
    });
    expect(z.locations).toEqual(['Rayon A', NO_LOCATION]);
    expect(inventoryOpenSchema.parse({ label: 'Tout', locations: null }).locations).toBeNull();
  });

  it('dit si un produit est dans la zone et si deux zones se chevauchent', () => {
    expect(locationInZone('Rayon A', ['Rayon A'])).toBe(true);
    expect(locationInZone(null, ['Rayon A'])).toBe(false);
    expect(locationInZone(null, [NO_LOCATION])).toBe(true);
    expect(locationInZone('Réserve', null)).toBe(true);
    expect(zonesOverlap(['A'], ['B'])).toBe(false);
    expect(zonesOverlap(['A', 'B'], ['B'])).toBe(true);
    expect(zonesOverlap(null, ['B'])).toBe(true);
    expect(zoneLabel(['A', NO_LOCATION])).toBe('A, Sans emplacement');
    expect(zoneLabel(null)).toBe('Toute l’officine');
  });

  it('calcule l’écart sur le théorique du comptage, borné par le stock actuel', () => {
    // 10 attendus, 8 comptés ; 3 vendus depuis : on retire 2 (il en reste 5 → 5).
    expect(inventoryAdjustment(8, 10, 7)).toEqual({ gap: -2, applied: -2 });
    expect(inventoryAdjustment(12, 10, 10)).toEqual({ gap: 2, applied: 2 });
    // 5 attendus, 0 compté, mais 4 vendus depuis : on ne retire que le 1 restant.
    expect(inventoryAdjustment(0, 5, 1)).toEqual({ gap: -5, applied: -1 });
  });
});
