import type { z } from 'zod';
import { AppError } from '../errors.ts';

/** Validate untrusted input; report field paths and messages, never echo values. */
export function parseInput<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  const issues = result.error.issues.slice(0, 8).map((i) => ({ path: i.path.join('.'), message: i.message }));
  throw new AppError('INVALID_REQUEST', 'The request was not valid.', { status: 400, details: { issues } });
}
