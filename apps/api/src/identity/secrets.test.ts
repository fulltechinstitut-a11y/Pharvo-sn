import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret } from '../common/crypto';
import {
  assertPasswordPolicy,
  assertPinPolicy,
  currentTotp,
  hashSecret,
  newTotpSecret,
  verifySecret,
  verifyTotp,
} from './secrets';

describe('secrets', () => {
  it('impose une politique de mot de passe', () => {
    expect(() => assertPasswordPolicy('court1')).toThrow();
    expect(() => assertPasswordPolicy('seulementdeslettres')).toThrow();
    expect(() => assertPasswordPolicy('Pharmacie2026')).not.toThrow();
  });

  it('refuse les PIN triviaux', () => {
    for (const pin of ['123', '1111', '1234', '9876', 'abcd'])
      expect(() => assertPinPolicy(pin)).toThrow();
    expect(() => assertPinPolicy('4826')).not.toThrow();
  });

  it('hache et vérifie avec argon2id', async () => {
    const h = await hashSecret('4826');
    expect(h).toMatch(/^\$argon2id\$/);
    expect(await verifySecret(h, '4826')).toBe(true);
    expect(await verifySecret(h, '4827')).toBe(false);
    expect(await verifySecret(null, '4826')).toBe(false);
  });

  it('chiffre les secrets MFA de façon authentifiée', () => {
    const enc = encryptSecret('JBSWY3DPEHPK3PXP');
    expect(enc).not.toContain('JBSWY3DPEHPK3PXP');
    expect(decryptSecret(enc)).toBe('JBSWY3DPEHPK3PXP');
    const [v, iv, tag, ct] = enc.split('.');
    const tampered = [v, iv, tag, `${ct!.slice(0, -2)}AA`].join('.');
    expect(() => decryptSecret(tampered)).toThrow();
  });

  it('vérifie un TOTP et bloque le rejeu', () => {
    const secret = newTotpSecret();
    const now = Date.UTC(2026, 11, 8, 10, 0, 0);
    const code = currentTotp(secret, now);
    const step = verifyTotp(secret, code, null, now);
    expect(step).not.toBeNull();
    expect(verifyTotp(secret, code, step, now)).toBeNull();
    expect(verifyTotp(secret, '000000', null, now + 10 * 60_000)).toBeNull();
    expect(verifyTotp(secret, 'abc', null, now)).toBeNull();
  });
});
