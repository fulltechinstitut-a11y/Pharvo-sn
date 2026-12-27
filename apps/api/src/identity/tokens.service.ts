import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { randomToken, sha256Hex } from '../common/crypto';
import { LinkInvalidError } from '../common/errors';

export type TokenPurpose = 'activation' | 'email' | 'password';

/** Durée de validité des liens. */
export const TOKEN_TTL_MS: Record<TokenPurpose, number> = {
  activation: 48 * 60 * 60 * 1000,
  email: 24 * 60 * 60 * 1000,
  password: 60 * 60 * 1000,
};

export type TokenSubject =
  | { purpose: 'activation'; email: string; signupId: string }
  | { purpose: 'email' | 'password'; email: string; tenantId: string; userId: string };

export interface TokenRow {
  id: string;
  email: string;
  signup_id: string | null;
  tenant_id: string | null;
  user_id: string | null;
}

/**
 * Liens à usage unique envoyés par e-mail (ADR-0032). Seule l'empreinte est en base. Toutes les
 * méthodes s'exécutent dans la transaction de plateforme de l'appelant.
 */
@Injectable()
export class TokensService {
  /** Nouveau lien ; les liens précédents du même usage pour la même personne sont annulés. */
  async issueWith(client: PoolClient, s: TokenSubject): Promise<string> {
    const signupId = s.purpose === 'activation' ? s.signupId : null;
    const tenantId = s.purpose === 'activation' ? null : s.tenantId;
    const userId = s.purpose === 'activation' ? null : s.userId;
    const now = Date.now();
    await client.query(
      `UPDATE account_tokens SET used_at = $3
       WHERE purpose = $1 AND coalesce(signup_id, user_id) = $2 AND used_at IS NULL`,
      [s.purpose, signupId ?? userId, new Date(now)],
    );
    const token = randomToken();
    await client.query(
      `INSERT INTO account_tokens (purpose, token_hash, email, signup_id, tenant_id, user_id, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        s.purpose,
        sha256Hex(token),
        s.email,
        signupId,
        tenantId,
        userId,
        new Date(now + TOKEN_TTL_MS[s.purpose]),
      ],
    );
    return token;
  }

  /** Lien encore valable, ligne verrouillée : deux clics simultanés ne servent qu'une fois. */
  async findWith(client: PoolClient, purpose: TokenPurpose, token: string): Promise<TokenRow> {
    const { rows } = await client.query<TokenRow>(
      `SELECT id, email, signup_id, tenant_id, user_id FROM account_tokens
       WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > $3
       FOR UPDATE`,
      [sha256Hex(token), purpose, new Date(Date.now())],
    );
    if (!rows[0]) {
      throw new LinkInvalidError(
        'Ce lien n’est plus valable : il a déjà servi, a expiré ou a été remplacé par un plus récent',
      );
    }
    return rows[0];
  }

  async consumeWith(client: PoolClient, id: string): Promise<void> {
    await client.query('UPDATE account_tokens SET used_at = $2 WHERE id = $1', [
      id,
      new Date(Date.now()),
    ]);
  }
}
