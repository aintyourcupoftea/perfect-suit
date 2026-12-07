import { AppError } from '../errors.ts';

export type AiErrorCode =
  | 'AI_NOT_INSTALLED'
  | 'AI_NOT_AUTHENTICATED'
  | 'AI_PAID_AUTH_BLOCKED'
  | 'AI_USAGE_LIMIT'
  | 'AI_RATE_LIMITED'
  | 'AI_OVERLOADED'
  | 'AI_MODEL_UNAVAILABLE'
  | 'AI_INPUT_TOO_LARGE'
  | 'AI_TIMEOUT'
  | 'AI_CANCELLED'
  | 'AI_BAD_OUTPUT'
  | 'AI_REFUSED'
  | 'AI_FAILED';

const DEFAULTS: Record<AiErrorCode, { status: number; message: string; action: string | null; retryable: boolean }> = {
  AI_NOT_INSTALLED: {
    status: 503,
    message: 'Claude Code was not found on this computer.',
    action: 'Install Claude Code (https://code.claude.com), sign in by running `claude` once in a terminal (Terminal on a Mac, PowerShell on Windows), then click "Check again" in Settings.',
    retryable: false,
  },
  AI_NOT_AUTHENTICATED: {
    status: 503,
    message: 'Claude Code is not signed in.',
    action: 'Open a terminal (Terminal on a Mac, PowerShell on Windows), run `claude`, type /login and finish signing in with your Claude account. Then click "Check again".',
    retryable: false,
  },
  AI_PAID_AUTH_BLOCKED: {
    status: 503,
    message: 'Claude Code is signed in with an account that is billed per token (API key, Console or cloud provider), not a Claude subscription.',
    action: 'Sign in to Claude Code with your Pro or Max subscription (`claude auth login`), or explicitly allow per-token billing in Settings.',
    retryable: false,
  },
  AI_USAGE_LIMIT: {
    status: 429,
    message: 'Your Claude plan usage limit has been reached.',
    action: 'Limits reset on a rolling 5-hour window and weekly. Try again after the reset time shown in Claude (Settings → Usage on claude.ai).',
    retryable: true,
  },
  AI_RATE_LIMITED: {
    status: 429,
    message: 'Claude is rate-limiting requests right now.',
    action: 'Wait a minute and try again.',
    retryable: true,
  },
  AI_OVERLOADED: {
    status: 503,
    message: 'Claude is temporarily overloaded.',
    action: 'Try again in a few minutes.',
    retryable: true,
  },
  AI_MODEL_UNAVAILABLE: {
    status: 400,
    message: 'The selected Claude model is not available on your plan.',
    action: 'Choose a different model in Settings (Sonnet works on every paid plan).',
    retryable: false,
  },
  AI_INPUT_TOO_LARGE: {
    status: 413,
    message: 'The document is too long for Claude to process in one go.',
    action: 'Shorten the text (for job postings, paste only the role description) and try again.',
    retryable: false,
  },
  AI_TIMEOUT: {
    status: 504,
    message: 'Claude took too long to respond.',
    action: 'Try again. Long resumes and postings can take a couple of minutes.',
    retryable: true,
  },
  AI_CANCELLED: { status: 499, message: 'The operation was cancelled.', action: null, retryable: true },
  AI_BAD_OUTPUT: {
    status: 502,
    message: 'Claude returned an answer we could not use.',
    action: 'Try again. If it keeps failing, try a different model in Settings.',
    retryable: true,
  },
  AI_REFUSED: {
    status: 422,
    message: 'Claude declined to process this request.',
    action: 'Check the resume or job text for anything unusual, then try again.',
    retryable: false,
  },
  AI_FAILED: {
    status: 502,
    message: 'The request to Claude failed.',
    action: 'Try again. If it keeps happening, run `claude` in a terminal to check that it works.',
    retryable: true,
  },
};

/**
 * An error for a service other than Claude: the same code and advice, with
 * the service's name where the default text says "Claude", and no advice
 * about Claude Code.
 */
export function serviceError(service: string, code: AiErrorCode, opts: { message?: string; action?: string | null; cause?: unknown; details?: unknown } = {}): AiError {
  const d = DEFAULTS[code];
  return new AiError(code, {
    ...opts,
    message: opts.message ?? d.message.replace(/\bClaude\b/g, service),
    action: opts.action !== undefined ? opts.action : code === 'AI_FAILED' ? 'Try again. If it keeps happening, try a different model in Settings.' : d.action,
  });
}

export class AiError extends AppError {
  declare readonly code: AiErrorCode;

  constructor(code: AiErrorCode, opts: { message?: string; action?: string | null; cause?: unknown; details?: unknown } = {}) {
    const d = DEFAULTS[code];
    super(code, opts.message ?? d.message, {
      status: d.status,
      action: opts.action === undefined ? d.action : opts.action,
      retryable: d.retryable,
      cause: opts.cause,
      details: opts.details,
    });
    this.name = 'AiError';
  }
}

/**
 * Classify the `result` text Claude Code prints when `is_error` is true.
 * Patterns come from observed outputs (e.g. "Not logged in · Please run /login",
 * "There's an issue with the selected model", "Fable 5.1 requires usage credits").
 */
export function classifyCliError(resultText: string, apiStatus: number | null): AiError {
  const text = resultText.trim();
  const short = text.length > 300 ? `${text.slice(0, 300)}…` : text;
  if (/not logged in|please run \/login|invalid api key|oauth token (has )?(expired|revoked)|authentication[_ ]failed|unauthori[sz]ed/i.test(text) || apiStatus === 401) {
    return new AiError('AI_NOT_AUTHENTICATED');
  }
  if (/requires usage credits/i.test(text)) {
    return new AiError('AI_MODEL_UNAVAILABLE', {
      message: 'That model needs paid usage credits on your plan.',
      action: 'Choose Sonnet or Opus in Settings.',
    });
  }
  if (/usage limit|limit reached|limit will reset|out of (extra )?usage|weekly limit|session limit|credit balance/i.test(text)) {
    const reset = /reset[s]?\s+(?:at\s+)?([^.·|]{3,40})/i.exec(text)?.[1]?.trim();
    return new AiError('AI_USAGE_LIMIT', reset ? { message: `Your Claude plan usage limit has been reached (resets ${reset}).` } : {});
  }
  if (/rate[_ ]limit|too many requests/i.test(text) || apiStatus === 429) return new AiError('AI_RATE_LIMITED');
  if (/overloaded|over capacity/i.test(text) || apiStatus === 529 || apiStatus === 503) return new AiError('AI_OVERLOADED');
  if (/issue with the selected model|model.*(not (exist|found|available)|access)/i.test(text) || apiStatus === 404) {
    return new AiError('AI_MODEL_UNAVAILABLE');
  }
  if (/prompt is too long|context (window|length)|too large/i.test(text) || apiStatus === 413) return new AiError('AI_INPUT_TOO_LARGE');
  return new AiError('AI_FAILED', { details: { claudeMessage: short } });
}
