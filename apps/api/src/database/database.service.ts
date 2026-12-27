import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Pool, types, type PoolClient } from 'pg';
import { pgConfigFromEnv, poolMaxFromEnv } from './pg-config';

// Une colonne DATE (ex. péremption d'un lot) est une date de calendrier, sans heure ni fuseau :
// on la garde telle quelle (« AAAA-MM-JJ ») au lieu d'en faire un Date JavaScript, qui la
// décalerait d'un jour selon le fuseau du serveur.
types.setTypeParser(types.builtins.DATE, (v) => v);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  readonly pool: Pool | null;

  constructor() {
    const config = pgConfigFromEnv();
    this.pool = config
      ? new Pool({ ...config, max: poolMaxFromEnv(), idleTimeoutMillis: 10_000 })
      : null;
  }

  /** Vrai si la base répond ; faux si elle est injoignable ou non configurée. */
  async ping(): Promise<boolean> {
    if (!this.pool) return false;
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  private requirePool(): Pool {
    if (!this.pool) throw new Error('DATABASE_URL non configuré');
    return this.pool;
  }

  /**
   * Exécute `fn` dans une transaction métier limitée à une officine :
   * rôle applicatif `pharvo_app` (soumis à la RLS, sans UPDATE/DELETE sur le journal)
   * et `app.tenant_id` positionné pour la seule durée de la transaction.
   */
  async withTenant<T>(tenantId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    if (!UUID_RE.test(tenantId)) throw new Error(`Identifiant d'officine invalide : ${tenantId}`);
    return this.transaction(async (client) => {
      await client.query('SET LOCAL ROLE pharvo_app');
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      return fn(client);
    });
  }

  /**
   * Transaction de plateforme (hors officine), réservée à l'administration technique :
   * création d'officine, migrations. N'est jamais exposée aux utilisateurs métier.
   */
  async withPlatform<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.transaction(fn);
  }

  /**
   * Dans une transaction de plateforme déjà ouverte, exécute `fn` avec les droits d'une officine
   * (mêmes règles que `withTenant`), puis rend la main à la plateforme. Tout reste dans une seule
   * transaction : si une étape échoue, rien n'est enregistré.
   */
  async asTenant<T>(
    client: PoolClient,
    tenantId: string,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    if (!UUID_RE.test(tenantId)) throw new Error(`Identifiant d'officine invalide : ${tenantId}`);
    await client.query('SET LOCAL ROLE pharvo_app');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    // En cas d'erreur, la transaction entière est annulée par l'appelant : rien à rétablir.
    const result = await fn(client);
    await client.query("SELECT set_config('app.tenant_id', '', true)");
    await client.query('RESET ROLE');
    return result;
  }

  private async transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.requirePool().connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool?.end();
  }
}
