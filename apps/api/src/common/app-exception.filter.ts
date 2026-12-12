import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import {
  IdempotencyConflictError,
  InvalidOperationError,
  TenantMismatchError,
} from '../journal/journal.errors';
import { AppError } from './errors';

interface ReplyLike {
  status(code: number): ReplyLike;
  send(body: unknown): void;
}

function toResponse(err: unknown): { status: number; code: string; message: string } {
  if (err instanceof AppError) return { status: err.status, code: err.code, message: err.message };
  if (err instanceof InvalidOperationError) {
    return { status: 400, code: 'invalid_operation', message: err.message };
  }
  if (err instanceof TenantMismatchError) {
    return { status: 403, code: 'tenant_mismatch', message: err.message };
  }
  if (err instanceof IdempotencyConflictError) {
    return { status: 409, code: 'idempotency_conflict', message: err.message };
  }
  // Gel d'inventaire posé en base (migration 0024, ADR-0028) : mouvement refusé, message clair.
  if ((err as { code?: unknown } | null)?.code === 'PH409' && err instanceof Error) {
    return { status: 409, code: 'inventory_frozen', message: err.message };
  }
  if (err instanceof HttpException) {
    return { status: err.getStatus(), code: 'http_error', message: err.message };
  }
  return { status: 500, code: 'internal_error', message: 'Erreur interne' };
}

@Catch()
export class AppExceptionFilter implements ExceptionFilter {
  catch(err: unknown, host: ArgumentsHost): void {
    const { status, code, message } = toResponse(err);
    if (status === 500) console.error(err);
    host.switchToHttp().getResponse<ReplyLike>().status(status).send({ code, message });
  }
}
