import type { z } from 'zod';
import { ValidationError } from './errors';

export function parseBody<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body ?? {});
  if (!result.success) {
    const first = result.error.issues[0];
    throw new ValidationError(
      first ? `${first.path.join('.') || 'corps'} : ${first.message}` : 'Requête invalide',
    );
  }
  return result.data;
}
