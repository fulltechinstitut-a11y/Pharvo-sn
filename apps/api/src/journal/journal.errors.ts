export class InvalidOperationError extends Error {
  override readonly name = 'InvalidOperationError';
}

/** L'officine n'existe pas ou n'est pas celle de la transaction courante. */
export class TenantMismatchError extends Error {
  override readonly name = 'TenantMismatchError';
}

/** Un même identifiant a été réutilisé avec un contenu différent. */
export class IdempotencyConflictError extends Error {
  override readonly name = 'IdempotencyConflictError';
}
