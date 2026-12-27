/** Erreurs applicatives traduites en réponses HTTP par AppExceptionFilter. */
export abstract class AppError extends Error {
  abstract readonly status: number;
  /** Code stable, exploitable par les clients (caisse, back-office). */
  abstract readonly code: string;
}

export class ValidationError extends AppError {
  readonly status = 400;
  readonly code = 'validation_error';
}

export class UnauthorizedError extends AppError {
  readonly status = 401;
  readonly code: string;
  constructor(message = 'Authentification requise', code = 'unauthorized') {
    super(message);
    this.code = code;
  }
}

export class ForbiddenError extends AppError {
  readonly status = 403;
  readonly code = 'forbidden';
}

/** Mot de passe choisi par quelqu'un d'autre : à remplacer avant tout autre accès (ADR-0032). */
export class PasswordChangeRequiredError extends AppError {
  readonly status = 403;
  readonly code = 'password_change_required';
}

/** Bon mot de passe, mais appareil inconnu : code à 6 chiffres demandé (ADR-0032). */
export class NewDeviceError extends AppError {
  readonly status = 403;
  readonly code: string;
  constructor(message: string, code = 'new_device') {
    super(message);
    this.code = code;
  }
}

/** Lien reçu par e-mail déjà utilisé, expiré ou inconnu. */
export class LinkInvalidError extends AppError {
  readonly status = 410;
  readonly code = 'link_invalid';
}

/** Service d'envoi d'e-mails absent ou en panne : rien n'a été fait. */
export class EmailUnavailableError extends AppError {
  readonly status = 503;
  readonly code = 'email_unavailable';
}

export class NotFoundError extends AppError {
  readonly status = 404;
  readonly code = 'not_found';
}

export class ConflictError extends AppError {
  readonly status = 409;
  readonly code = 'conflict';
}

/** Stock insuffisant au moment d'enregistrer la vente (dernier article vendu ailleurs). */
export class StockConflictError extends AppError {
  readonly status = 409;
  readonly code = 'stock_conflict';
}

export class AccountLockedError extends AppError {
  readonly status = 423;
  readonly code = 'account_locked';
}

/** L'action demande la co-signature d'une personne habilitée (ex. pharmacien, ordonnance). */
export class ApprovalRequiredError extends AppError {
  readonly status = 403;
  readonly code: string;
  /** `credit_approval_required` : crédit au-delà du plafond du client (ADR-0012). */
  constructor(message: string, code = 'approval_required') {
    super(message);
    this.code = code;
  }
}

/** Essai terminé, abonnement échu ou officine suspendue : accès bloqué (ADR-0010). */
export class SubscriptionInactiveError extends AppError {
  readonly status = 402;
  readonly code = 'subscription_inactive';
}

/** Vente impossible sans session de caisse ouverte par son auteur (ADR-0011). */
export class CashSessionRequiredError extends AppError {
  readonly status = 409;
  readonly code = 'cash_session_required';
}
