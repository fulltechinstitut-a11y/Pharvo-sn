import { describe, expect, it } from 'vitest';
import {
  activationSchema,
  loginFromName,
  signupActionAllowed,
  signupInputSchema,
  subscriptionAccess,
} from './platform';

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
    address: 'Rue 1',
    licenseNumber: 'AUT-1',
  };

  it('normalise l’e-mail et propose un forfait par défaut', () => {
    const r = signupInputSchema.parse(base);
    expect(r.email).toBe('awa.diop@exemple.sn');
    expect(r.plan).toBe('dispensation');
  });

  it('refuse un e-mail, un téléphone, une adresse ou une autorisation manquants', () => {
    expect(signupInputSchema.safeParse({ ...base, email: 'awa' }).success).toBe(false);
    expect(signupInputSchema.safeParse({ ...base, phone: 'abc' }).success).toBe(false);
    expect(signupInputSchema.safeParse({ ...base, address: '' }).success).toBe(false);
    expect(signupInputSchema.safeParse({ ...base, licenseNumber: ' ' }).success).toBe(false);
  });

  it('n’autorise une décision que depuis un statut encore ouvert', () => {
    expect(signupActionAllowed('approve', 'info_requested')).toBe(true);
    expect(signupActionAllowed('review', 'in_review')).toBe(false);
    for (const a of ['review', 'request_info', 'approve', 'reject'] as const) {
      expect(signupActionAllowed(a, 'approved')).toBe(false);
      expect(signupActionAllowed(a, 'rejected')).toBe(false);
    }
  });

  it('tire du nom un identifiant de caisse toujours valide', () => {
    expect(loginFromName('Aïssatou  Ndiaye-Fall')).toBe('aissatou.ndiaye.fall');
    for (const name of ['Li', '李', 'x'.repeat(39) + ' yz', 'Awa Diop']) {
      expect(loginFromName(name)).toMatch(/^[a-z0-9][a-z0-9._-]{2,39}$/);
    }
  });

  it('activation : refuse tout champ qui désignerait une officine', () => {
    const ok = {
      token: 'x'.repeat(43),
      firstName: 'Awa',
      lastName: 'Diop',
      password: 'Officine-2026',
      deviceName: 'Ordinateur',
    };
    expect(activationSchema.safeParse(ok).success).toBe(true);
    expect(activationSchema.safeParse({ ...ok, tenantId: 't' }).success).toBe(false);
  });
});
