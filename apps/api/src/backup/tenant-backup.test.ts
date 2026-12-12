import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { backupKey, decryptDump, encryptDump, summarize, type TenantDump } from './tenant-backup';

const dump: TenantDump = {
  format: 'pharvo-tenant-backup',
  version: 1,
  tenantId: 't1',
  exportedAt: '2026-12-12T00:00:00.000Z',
  migrations: ['0001_init.sql'],
  order: ['tenants', 'operations'],
  tables: {
    tenants: [{ id: 't1', name: 'Pharmacie secrète' }],
    operations: [{ seq: 1 }, { seq: 2 }],
  },
  platformAdmins: [],
};

describe('chiffrement des sauvegardes', () => {
  const key = randomBytes(32);

  it('relit à l’identique, sans texte en clair dans le fichier', () => {
    const file = encryptDump(dump, key);
    expect(file.includes(Buffer.from('Pharmacie secrète'))).toBe(false);
    expect(decryptDump(file, key)).toEqual(dump);
    expect(summarize(dump)).toEqual({ tables: 2, rows: 3, operations: 2 });
  });

  it('refuse une mauvaise clé, un fichier altéré ou étranger', () => {
    const file = encryptDump(dump, key);
    expect(() => decryptDump(file, randomBytes(32))).toThrow('mauvaise clé');
    const bad = Buffer.from(file);
    bad.writeUInt8(bad.readUInt8(40) ^ 1, 40);
    expect(() => decryptDump(bad, key)).toThrow('altéré');
    expect(() => decryptDump(Buffer.from('bonjour'), key)).toThrow('pas une sauvegarde');
  });

  it('exige une clé de 32 octets en base64', () => {
    expect(() => backupKey(undefined)).toThrow('32 octets');
    expect(() => backupKey(randomBytes(16).toString('base64'))).toThrow('32 octets');
    expect(backupKey(key.toString('base64'))).toEqual(key);
  });
});
