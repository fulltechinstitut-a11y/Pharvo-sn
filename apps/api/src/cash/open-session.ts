import type { PoolClient } from 'pg';
import { CashSessionRequiredError, ConflictError } from '../common/errors';
import type { AuthContext } from '../identity/auth.types';

/** Appareil de type « back-office » : la personne y gère sa propre caisse (ADR-0034). */
export async function isBackofficeDevice(client: PoolClient, deviceId: string): Promise<boolean> {
  const { rowCount } = await client.query(
    `SELECT 1 FROM devices WHERE id = $1 AND kind = 'backoffice'`,
    [deviceId],
  );
  return Boolean(rowCount);
}

/**
 * Session de caisse ouverte par l'auteur, sur ce poste (ADR-0011) : exigée pour toute entrée
 * d'argent (vente, remboursement de crédit). Verrou partagé : une fermeture attend la fin des
 * opérations en cours. `fromBackoffice` : accepte aussi un appareil back-office (ADR-0034).
 */
export async function requireOpenCashSession(
  client: PoolClient,
  auth: AuthContext,
  message = 'Ouvrez votre caisse (fonds initial) avant de vendre',
  fromBackoffice = false,
): Promise<string> {
  const { rows } = await client.query<{ id: string; device_id: string }>(
    `SELECT id, device_id FROM cash_sessions
     WHERE user_id = $1 AND status = 'open' FOR SHARE`,
    [auth.userId],
  );
  const session = rows[0];
  if (!session) throw new CashSessionRequiredError(message);
  if (
    session.device_id !== auth.deviceId &&
    !(fromBackoffice && (await isBackofficeDevice(client, auth.deviceId)))
  ) {
    throw new ConflictError(
      "Votre session de caisse est ouverte sur un autre poste : utilisez ce poste ou fermez-la d'abord",
    );
  }
  return session.id;
}
