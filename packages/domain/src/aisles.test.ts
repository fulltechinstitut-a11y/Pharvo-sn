import { describe, expect, it } from 'vitest';
import { aisleInputSchema, positionLabel } from './aisles';
import { DEFAULT_PUBLIC_CONTACTS, publicContactsSchema, whatsappLink } from './public-contacts';
import { productInputSchema } from './stock';

describe('rayons (ADR-0031)', () => {
  it('nettoie la saisie d’un rayon et exige un nom', () => {
    expect(
      aisleInputSchema.parse({ name: '  Para   pharmacie ', description: ' ', placement: null }),
    ).toEqual({ name: 'Para pharmacie', description: null, placement: null });
    expect(aisleInputSchema.safeParse({ name: '   ' }).success).toBe(false);
    expect(aisleInputSchema.safeParse({ name: 'x'.repeat(61) }).success).toBe(false);
  });

  it('le rangement du produit est facultatif', () => {
    const p = productInputSchema.parse({ name: 'Doliprane', salePriceXof: 1 });
    expect(p).toMatchObject({ aisleId: null, shelf: null, shelfLevel: null, slot: null });
    const q = productInputSchema.parse({
      name: 'Doliprane',
      salePriceXof: 1,
      shelf: ' E02 ',
      slot: '',
    });
    expect(q).toMatchObject({ shelf: 'E02', slot: null });
  });

  it('libellé de position : rayon, étagère, niveau, emplacement', () => {
    expect(
      positionLabel({ aisleName: 'Parapharmacie', shelf: 'E02', shelfLevel: 'N03', slot: 'P05' }),
    ).toBe('Parapharmacie · Étagère E02 · Niveau N03 · Emplacement P05');
    expect(positionLabel({ location: 'Réserve', shelf: null, shelfLevel: null, slot: null })).toBe(
      'Réserve',
    );
    expect(positionLabel({ shelf: null, shelfLevel: null, slot: null })).toBeNull();
  });
});

describe('coordonnées publiques', () => {
  it('valide les liens en https et normalise numéro et e-mail', () => {
    expect(publicContactsSchema.safeParse({ website: 'javascript:alert(1)' }).success).toBe(false);
    expect(publicContactsSchema.safeParse({ facebook: 'http://facebook.com/x' }).success).toBe(
      false,
    );
    const c = publicContactsSchema.parse({
      whatsappNumber: '+221 77 887 78 61',
      email: ' Equipe@Pharvo.SN ',
    });
    expect(c).toMatchObject({ whatsappNumber: '221778877861', email: 'equipe@pharvo.sn' });
    expect(c.whatsappButton).toBe(true);
    expect(publicContactsSchema.safeParse({ whatsappNumber: '12' }).success).toBe(false);
  });

  it('lien WhatsApp : message pré-rempli avec le numéro, sinon lien Business, sinon rien', () => {
    expect(whatsappLink(DEFAULT_PUBLIC_CONTACTS)).toMatch(/^https:\/\/wa\.me\/221778877861\?text=/);
    expect(
      whatsappLink({
        whatsappNumber: null,
        whatsappUrl: 'https://wa.me/message/X',
        whatsappMessage: 'a',
      }),
    ).toBe('https://wa.me/message/X');
    expect(whatsappLink({ whatsappNumber: null, whatsappUrl: null, whatsappMessage: null })).toBe(
      null,
    );
  });
});
