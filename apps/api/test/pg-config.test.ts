import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pgConfigFromEnv } from '../src/database/pg-config';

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
});
