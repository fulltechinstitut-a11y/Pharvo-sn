import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { LOCK_DURATION_MS } from './auth.types';

/** Une clé et le nombre d'échecs tolérés sur la fenêtre avant blocage temporaire. */
export interface ThrottleKey {
  key: string;
  max: number;
}

/**
 * Limite d'essais par clé, indépendante des comptes (ADR-0032). Sert quand l'échec ne désigne pas
 * un compte précis : verrouiller des comptes d'autres officines serait une nuisance offerte à
 * n'importe qui.
 */
@Injectable()
export class ThrottleService {
  constructor(private readonly db: DatabaseService) {}

  async isBlocked(keys: ThrottleKey[]): Promise<boolean> {
    return this.db.withPlatform(async (client) => {
      const { rowCount } = await client.query(
        'SELECT 1 FROM auth_throttle WHERE key = ANY($1) AND blocked_until > $2',
        [keys.map((k) => k.key), new Date(Date.now())],
      );
      return Boolean(rowCount);
    });
  }

  /** Compte un échec. L'incrément est fait par la base : des essais parallèles comptent tous. */
  async fail(keys: ThrottleKey[]): Promise<void> {
    const now = Date.now();
    await this.db.withPlatform(async (client) => {
      // Ordre fixe des clés : deux requêtes simultanées ne s'attendent jamais l'une l'autre.
      for (const { key, max } of [...keys].sort((a, b) => (a.key < b.key ? -1 : 1))) {
        await client.query(
          `INSERT INTO auth_throttle AS t (key, failures, window_start) VALUES ($1, 1, $2)
           ON CONFLICT (key) DO UPDATE SET
             failures = CASE WHEN t.window_start <= $3 THEN 1 ELSE t.failures + 1 END,
             window_start = CASE WHEN t.window_start <= $3 THEN $2 ELSE t.window_start END,
             blocked_until = CASE
               WHEN t.window_start > $3 AND t.failures + 1 >= $4 THEN $5 ELSE t.blocked_until END`,
          [
            key,
            new Date(now),
            new Date(now - LOCK_DURATION_MS),
            max,
            new Date(now + LOCK_DURATION_MS),
          ],
        );
      }
      await client.query('DELETE FROM auth_throttle WHERE window_start < $1', [
        new Date(now - 24 * 60 * 60 * 1000),
      ]);
    });
  }
}
