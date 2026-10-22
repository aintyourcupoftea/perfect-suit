/**
 * Errors that are safe to show to the user. Anything else is reported as a
 * generic internal error so stack traces and local paths never reach the UI.
 */
export class AppError extends Error {
  readonly code: string;
  readonly status: number;
  readonly action: string | null;
  readonly details: unknown;
  readonly retryable: boolean;

  constructor(
    code: string,
    message: string,
    opts: { status?: number; action?: string | null; details?: unknown; retryable?: boolean; cause?: unknown } = {},
  ) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = 'AppError';
    this.code = code;
    this.status = opts.status ?? 400;
    this.action = opts.action ?? null;
    this.details = opts.details;
    this.retryable = opts.retryable ?? false;
  }

  toBody(): { error: { code: string; message: string; action: string | null; details?: unknown } } {
    return {
      error: {
        code: this.code,
        message: this.message,
        action: this.action,
        ...(this.details === undefined ? {} : { details: this.details }),
      },
    };
  }
}

export const notFound = (what: string): AppError => new AppError('NOT_FOUND', `${what} was not found.`, { status: 404 });

export const conflict = (code: string, message: string, action?: string): AppError =>
  new AppError(code, message, { status: 409, action: action ?? null });

/** Serializable error summary stored on failed operations. */
export interface StoredError {
  code: string;
  message: string;
  action: string | null;
  retryable: boolean;
}

export function toStoredError(err: unknown): StoredError {
  if (err instanceof AppError) {
    return { code: err.code, message: err.message, action: err.action, retryable: err.retryable };
  }
  return {
    code: 'INTERNAL',
    message: 'Something went wrong on our side while doing that.',
    action: 'Try again. If it keeps happening, restart Perfect Suit and check the window it runs in.',
    retryable: true,
  };
}
