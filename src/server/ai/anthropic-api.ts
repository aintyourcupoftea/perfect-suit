import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { z } from 'zod';
import type { ModelChoice } from '../../shared/common.ts';
import { AiError } from './errors.ts';
import { serviceNameFor } from './openai-compatible.ts';
import { redactSecrets } from './redact.ts';
import { Semaphore } from './semaphore.ts';
import type { AiCallObserver, AiProvider, ProviderProblem, ProviderStatus, StructuredRequest, StructuredResponse } from './types.ts';

/*
 * The Claude API with an API key: the provider a hosted deployment must use
 * (a Claude subscription can't be used on behalf of other people), and an
 * option for local use by anyone with a key.
 *
 * The key is read through a callback on every call and never leaves this
 * module: it isn't logged, put in a status, or returned to the browser.
 */

export const API_MODEL_IDS: Record<ModelChoice, string> = {
  sonnet: 'claude-sonnet-5-5',
  opus: 'claude-opus-5-5',
  haiku: 'claude-haiku-5-5',
};

/** List prices in USD per million tokens, for the diagnostics estimate only. */
const PRICES: Record<ModelChoice, { input: number; output: number }> = {
  sonnet: { input: 2, output: 10 },
  opus: { input: 4, output: 20 },
  haiku: { input: 0.1, output: 0.5 },
};

/** Room for adaptive thinking plus the largest structured result (a full profile). Streaming keeps a long answer from timing out. */
const MAX_OUTPUT_TOKENS = 64_000;
const MAX_PROMPT_CHARS = 600_000;
const STATUS_TTL_MS = 60_000;
export const DEFAULT_API_BASE_URL = 'https://api.anthropic.com';

/** Server-side refusal fallbacks are offered for these models; Haiku has none. */
const FALLBACK_MODELS = new Set<ModelChoice>(['sonnet', 'opus']);
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

export interface AnthropicApiOptions {
  /** Read on every call, so a key changed in Settings applies at once. Null means none is configured. */
  apiKey: () => string | null;
  /** Read on every call; null for the Anthropic API itself. */
  baseUrl?: () => string | null;
  /** Other model IDs for some choices (a gateway's own names); the rest keep the defaults. */
  models?: () => Partial<Record<ModelChoice, string | null>>;
  /** How many requests may be in flight at once across the whole server; further calls wait their turn. */
  maxConcurrent: number;
  observer?: AiCallObserver;
  /** Re-run a declined request on a fallback model, server side (Sonnet and Opus). Default true. */
  refusalFallbacks?: boolean;
  /** Label shown in Settings. */
  label?: string;
  /** Test hook: the fetch the SDK uses. */
  fetch?: typeof fetch;
  /** Test hook: SDK retries (default 2). */
  maxRetries?: number;
  /** Server log, for API errors the app has no code for. Their text is logged here and never sent to a browser. */
  log?: Pick<Console, 'warn'>;
}

export class AnthropicApiProvider implements AiProvider {
  readonly id = 'anthropic-api';
  readonly label: string;
  private readonly opts: AnthropicApiOptions;
  private readonly semaphore: Semaphore;
  private readonly inflight = new Set<AbortController>();
  private client: { key: string; baseUrl: string; value: Anthropic } | null = null;
  private cached: { value: ProviderStatus; at: number; key: string } | null = null;
  private shuttingDown = false;

  constructor(opts: AnthropicApiOptions) {
    this.opts = opts;
    this.label = opts.label ?? 'Claude API (API key)';
    this.semaphore = new Semaphore(Math.max(1, opts.maxConcurrent));
  }

  /** A gateway is a different recipient from Anthropic itself, so it has its own key and name for the privacy notice. */
  serviceKey(): string {
    const base = this.baseUrl();
    return base === DEFAULT_API_BASE_URL ? 'anthropic' : `anthropic:${new URL(base).host}`;
  }

  private service(): string {
    const base = this.baseUrl();
    return base === DEFAULT_API_BASE_URL ? 'Claude' : serviceNameFor(base);
  }

  private modelId(choice: ModelChoice): string {
    return this.opts.models?.()[choice]?.trim() || API_MODEL_IDS[choice];
  }

  private baseUrl(): string {
    return this.opts.baseUrl?.()?.trim() || DEFAULT_API_BASE_URL;
  }

  /** One SDK client per key and address. Credentials are always explicit, so nothing is picked up from the environment or ~/.config. */
  private sdk(): Anthropic {
    const key = this.opts.apiKey();
    if (!key) throw noKey();
    const baseUrl = this.baseUrl();
    if (this.client && this.client.key === key && this.client.baseUrl === baseUrl) return this.client.value;
    const value = new Anthropic({
      apiKey: key,
      authToken: null,
      baseURL: baseUrl,
      maxRetries: this.opts.maxRetries ?? 2,
      ...(this.opts.fetch ? { fetch: this.opts.fetch } : {}),
    });
    this.client = { key, baseUrl, value };
    return value;
  }

  async status(opts: { refresh?: boolean } = {}): Promise<ProviderStatus> {
    const key = this.opts.apiKey();
    const base: ProviderStatus = {
      provider: this.id,
      label: this.label,
      installed: true,
      version: null,
      binary: null,
      loggedIn: false,
      authMethod: 'api_key',
      subscriptionType: null,
      paidUsage: true,
      ready: false,
      problems: [],
      checkedAt: new Date().toISOString(),
      service: this.service(),
    };
    if (!key) {
      base.problems.push(problemFrom(noKey()));
      return base;
    }
    const cacheKey = `${key}\u0000${this.baseUrl()}`;
    if (!opts.refresh && this.cached && this.cached.key === cacheKey && Date.now() - this.cached.at < STATUS_TTL_MS) return this.cached.value;
    if (!opts.refresh) {
      // Without an explicit check, a configured key counts as ready; a bad one is reported by the first real call.
      const value = { ...base, loggedIn: true, ready: true };
      this.cached = { value, at: Date.now(), key: cacheKey };
      return value;
    }
    try {
      // Reading a model's details costs nothing and proves the key and address work.
      await this.sdk().models.retrieve(this.modelId('sonnet'), {}, { timeout: 15_000, maxRetries: 0 });
      const value = { ...base, loggedIn: true, ready: true };
      this.cached = { value, at: Date.now(), key: cacheKey };
      return value;
    } catch (err) {
      const mapped = mapApiError(err);
      // A model the key can't see still proves the key itself works.
      if (mapped.code === 'AI_MODEL_UNAVAILABLE') {
        const value = { ...base, loggedIn: true, ready: true };
        this.cached = { value, at: Date.now(), key: cacheKey };
        return value;
      }
      base.loggedIn = mapped.code !== 'AI_NOT_AUTHENTICATED';
      base.problems.push(problemFrom(mapped));
      this.cached = { value: base, at: Date.now(), key: cacheKey };
      return base;
    }
  }

  async generate<T>(req: StructuredRequest<T>): Promise<StructuredResponse<T>> {
    if (this.shuttingDown) throw new AiError('AI_CANCELLED', { message: 'Perfect Suit is shutting down.' });
    if (req.prompt.length + req.system.length > MAX_PROMPT_CHARS) throw new AiError('AI_INPUT_TOO_LARGE');
    const started = Date.now();
    const modelId = this.modelId(req.model);
    let attempts = 0;
    let model: string | null = null;
    let inputTokens = 0;
    let outputTokens: number | null = null;
    const observe = (ok: boolean, errorCode: string | null): void => {
      this.opts.observer?.({
        task: req.task,
        operationId: req.operationId ?? null,
        provider: this.id,
        model,
        ok,
        errorCode,
        durationMs: Date.now() - started,
        inputChars: req.prompt.length,
        outputTokens,
        costEstimateUsd: costOf(req.model, inputTokens, outputTokens ?? 0),
      });
    };

    try {
      const client = this.sdk();
      const release = await this.semaphore.acquire(req.signal);
      try {
        const format = zodOutputFormat(req.schema as z.ZodType<T>);
        let prompt = req.prompt;
        for (;;) {
          attempts++;
          const message = await this.call(client, req, modelId, format, prompt);
          model = message.model;
          inputTokens += (message.usage.input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0) + (message.usage.cache_read_input_tokens ?? 0);
          outputTokens = (outputTokens ?? 0) + (message.usage.output_tokens ?? 0);
          if (message.stop_reason === 'refusal') throw new AiError('AI_REFUSED');
          if (message.stop_reason === 'max_tokens') throw new AiError('AI_BAD_OUTPUT', { message: 'Claude’s answer was cut off before it was complete.' });
          const text = message.content
            .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
            .map((b) => b.text)
            .join('');
          let value: unknown;
          try {
            value = JSON.parse(text);
          } catch {
            value = undefined;
          }
          // The API enforces the schema's shape; Zod adds the limits it can't express (lengths, counts, formats).
          const parsed = value === undefined ? null : req.schema.safeParse(value);
          if (parsed?.success) {
            observe(true, null);
            return {
              data: parsed.data,
              meta: { provider: this.id, model, durationMs: Date.now() - started, outputTokens, costEstimateUsd: costOf(req.model, inputTokens, outputTokens), attempts },
            };
          }
          if (attempts >= 2) throw new AiError('AI_BAD_OUTPUT');
          const issues = parsed ? formatIssues(parsed.error) : '- (root): the result was not valid JSON';
          prompt = `${req.prompt}\n\n<validation_feedback>\nYour previous structured result failed validation:\n${issues}\nReturn a complete, corrected result.\n</validation_feedback>`;
        }
      } finally {
        release();
      }
    } catch (err) {
      const mapped = err instanceof AiError ? err : mapApiError(err);
      if (mapped.code === 'AI_NOT_AUTHENTICATED') this.cached = null;
      // A request the API refused for a reason the app can't name (a schema it won't accept, a parameter it dropped) must be visible to whoever runs it.
      if (mapped.code === 'AI_FAILED' && err instanceof Anthropic.APIError) {
        const body = err.error as { error?: { type?: string; message?: string } } | undefined;
        this.opts.log?.warn(`Claude API refused ${req.task} (${modelId}): HTTP ${err.status ?? '—'} ${body?.error?.type ?? ''} ${redactSecrets(body?.error?.message ?? err.message, [this.opts.apiKey()]).slice(0, 500)}`);
      }
      observe(false, mapped.code);
      throw mapped;
    }
  }

  private async call<T>(client: Anthropic, req: StructuredRequest<T>, modelId: string, format: ReturnType<typeof zodOutputFormat>, prompt: string): Promise<Anthropic.Beta.BetaMessage> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, req.timeoutMs);
    const onAbort = (): void => controller.abort();
    if (req.signal?.aborted) controller.abort();
    req.signal?.addEventListener('abort', onAbort, { once: true });
    this.inflight.add(controller);
    const fallbacks = this.opts.refusalFallbacks !== false && FALLBACK_MODELS.has(req.model);
    try {
      const stream = client.beta.messages.stream(
        {
          model: modelId,
          max_tokens: MAX_OUTPUT_TOKENS,
          // The fixed instructions are the same for every person, so they are cached across requests.
          system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: prompt }],
          thinking: { type: 'adaptive' },
          output_config: { effort: req.effort, format: { type: 'json_schema', schema: format.schema } },
          ...(fallbacks ? { betas: [FALLBACK_BETA], fallbacks: 'default' as const } : {}),
        },
        { signal: controller.signal, timeout: req.timeoutMs },
      );
      return await stream.finalMessage();
    } catch (err) {
      if (timedOut) throw new AiError('AI_TIMEOUT');
      if (req.signal?.aborted || this.shuttingDown) throw new AiError('AI_CANCELLED');
      throw err;
    } finally {
      clearTimeout(timer);
      req.signal?.removeEventListener('abort', onAbort);
      this.inflight.delete(controller);
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    for (const c of this.inflight) c.abort();
  }
}

function noKey(): AiError {
  return new AiError('AI_NOT_AUTHENTICATED', {
    message: 'No Claude API key is set.',
    action: 'Add an API key from platform.claude.com in Settings → AI connection, or switch back to Claude Code.',
  });
}

const API_FAILED_ACTION = 'Try again. If it keeps happening, try a different model in Settings.';

/** Typed SDK errors, most specific first, to the app's own error codes. API error text is kept out of the message. */
export function mapApiError(err: unknown): AiError {
  if (err instanceof AiError) return err;
  if (err instanceof Anthropic.APIUserAbortError) return new AiError('AI_CANCELLED');
  if (err instanceof Anthropic.APIConnectionTimeoutError) return new AiError('AI_TIMEOUT');
  if (err instanceof Anthropic.APIConnectionError) {
    return new AiError('AI_FAILED', { message: 'Could not reach the Claude API.', action: 'Check the internet connection (and the API address, if you changed it), then try again.' });
  }
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new AiError('AI_NOT_AUTHENTICATED', {
      message: 'The Claude API key was not accepted.',
      action: 'Check the key in Settings → AI connection (create one at platform.claude.com), then click "Check again".',
    });
  }
  if (err instanceof Anthropic.PaymentRequiredError) {
    return new AiError('AI_USAGE_LIMIT', { message: 'The Claude API account is out of credit.', action: 'Add credit or raise the spend limit at platform.claude.com, then try again.' });
  }
  if (err instanceof Anthropic.RateLimitError) return new AiError('AI_RATE_LIMITED');
  if (err instanceof Anthropic.NotFoundError) {
    return new AiError('AI_MODEL_UNAVAILABLE', { message: 'The selected Claude model is not available to this API key.', action: 'Choose a different model in Settings.' });
  }
  if (err instanceof Anthropic.ContentTooLargeError) return new AiError('AI_INPUT_TOO_LARGE');
  if (err instanceof Anthropic.BadRequestError) {
    if (/prompt is too long|too many tokens|context/i.test(err.message)) return new AiError('AI_INPUT_TOO_LARGE');
    return new AiError('AI_FAILED', { action: API_FAILED_ACTION, details: { apiStatus: 400 } });
  }
  if (err instanceof Anthropic.InternalServerError) return new AiError('AI_OVERLOADED');
  if (err instanceof Anthropic.APIError) return new AiError('AI_FAILED', { action: API_FAILED_ACTION, details: { apiStatus: err.status ?? null } });
  return new AiError('AI_FAILED', { action: API_FAILED_ACTION, cause: err });
}

function costOf(model: ModelChoice, input: number, output: number): number {
  const p = PRICES[model];
  return Math.round(((input * p.input + output * p.output) / 1_000_000) * 1e6) / 1e6;
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 12)
    .map((i) => `- ${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('\n');
}

function problemFrom(err: AiError): ProviderProblem {
  return { code: err.code, message: err.message, action: err.action };
}
