import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pgConfigFromEnv, poolMaxFromEnv } from '../src/database/pg-config';

describe('pgConfigFromEnv', () => {
  it('renvoie null sans DATABASE_URL', () => {
    expect(pgConfigFromEnv({})).toBeNull();
  });

  it('laisse l’URL telle quelle sans certificat (base locale)', () => {
    const url = 'postgres://pharvo:pharvo@localhost:5432/pharvo';
    expect(pgConfigFromEnv({ DATABASE_URL: url })).toEqual({ connectionString: url });
  });

  it('active la vérification du certificat et retire les paramètres TLS de l’URL', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pharvo-ca-'));
    const ca = join(dir, 'ca.crt');
    writeFileSync(ca, '-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n');
    const config = pgConfigFromEnv({
      DATABASE_URL:
        'postgresql://postgres.ref:secret@aws-0-eu-west-3.pooler.supabase.com:5432/postgres?sslmode=require&application_name=pharvo',
      DATABASE_SSL_CA: ca,
    });
    expect(config?.connectionString).not.toContain('sslmode');
    expect(config?.connectionString).toContain('application_name=pharvo');
    expect(config?.ssl).toEqual({
      ca: expect.stringContaining('BEGIN CERTIFICATE'),
      rejectUnauthorized: true,
    });
  });

  it('accepte le certificat sous forme de texte, même avec des « \\n » littéraux', () => {
    const config = pgConfigFromEnv({
      DATABASE_URL: 'postgresql://u:p@db.example:6543/postgres?sslmode=require',
      DATABASE_SSL_CA_PEM: '-----BEGIN CERTIFICATE-----\\nTEST\\n-----END CERTIFICATE-----',
    });
    expect(config?.connectionString).not.toContain('sslmode');
    expect(config?.ssl).toEqual({
      ca: '-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----',
      rejectUnauthorized: true,
    });
  });

  it('borne la taille du pool', () => {
    expect(poolMaxFromEnv({})).toBe(10);
    expect(poolMaxFromEnv({ DATABASE_POOL_MAX: '2' })).toBe(2);
    expect(poolMaxFromEnv({ DATABASE_POOL_MAX: '0' })).toBe(10);
    expect(poolMaxFromEnv({ DATABASE_POOL_MAX: 'abc' })).toBe(10);
  });
});
