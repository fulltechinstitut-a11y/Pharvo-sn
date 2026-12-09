import { describe, expect, it } from 'vitest';
import { signupInputSchema, subscriptionAccess } from './platform';

describe('abonnements', () => {
  const now = new Date('2026-12-09T12:00:00Z');

  it('autorise pendant l’essai et bloque après', () => {
    expect(
      subscriptionAccess(
        { status: 'trial', trialEndsAt: '2026-12-10T00:00:00Z', paidUntil: null },
        now,
      ),
    ).toEqual({ allowed: true, reason: 'trial' });
    expect(
      subscriptionAccess(
        { status: 'trial', trialEndsAt: '2026-12-09T11:59:59Z', paidUntil: null },
        now,
      ),
    ).toEqual({ allowed: false, reason: 'trial_ended' });
  });

  it('un abonnement payé couvre sa dernière journée, heure de Dakar', () => {
    const s = { status: 'active' as const, trialEndsAt: null, paidUntil: '2026-12-09' };
    expect(subscriptionAccess(s, now).allowed).toBe(true);
    expect(subscriptionAccess(s, new Date('2026-12-10T00:00:01Z'))).toEqual({
      allowed: false,
      reason: 'payment_due',
    });
  });

  it('une officine suspendue est bloquée', () => {
    expect(
      subscriptionAccess({ status: 'suspended', trialEndsAt: null, paidUntil: '2030-01-01' }, now)
        .allowed,
    ).toBe(false);
  });
});

describe('demande d’inscription', () => {
  const base = {
    pharmacyName: 'Pharmacie du Fleuve',
    city: 'Saint-Louis',
    ownerFullName: 'Awa Diop',
    email: ' Awa.Diop@Exemple.SN ',
    phone: '+221 77 000 00 00',
    ownerLogin: 'Awa.Diop',
    plan: 'dispensation',
  };

  it('normalise l’e-mail et l’identifiant', () => {
    const r = signupInputSchema.parse(base);
    expect(r.email).toBe('awa.diop@exemple.sn');
    expect(r.ownerLogin).toBe('awa.diop');
    expect(r.address).toBeNull();
  });

  it('refuse un e-mail, un téléphone ou un identifiant invalides', () => {
    expect(signupInputSchema.safeParse({ ...base, email: 'awa' }).success).toBe(false);
    expect(signupInputSchema.safeParse({ ...base, phone: 'abc' }).success).toBe(false);
    expect(signupInputSchema.safeParse({ ...base, ownerLogin: 'a b' }).success).toBe(false);
  });
});
