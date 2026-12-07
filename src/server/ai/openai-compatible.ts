import type { z } from 'zod';
import type { ModelChoice } from '../../shared/common.ts';
import { isLoopbackUrl } from './base-url.ts';
import { AiError, serviceError } from './errors.ts';
import { toCliJsonSchema } from './json-schema.ts';
import { redactSecrets } from './redact.ts';
import { Semaphore } from './semaphore.ts';
import type { AiCallObserver, AiProvider, ProviderProblem, ProviderStatus, StructuredRequest, StructuredResponse } from './types.ts';

/*
 * Any service that speaks OpenAI's Chat Completions format: OpenAI itself,
 * OpenRouter and other routers, Groq, DeepSeek, Mistral, Gemini's
 * compatible endpoint, or a model on this computer through Ollama, LM Studio
 * or vLLM. One address, one key, and a model for each of the app's three
 * choices (balanced, thorough, fast).
 *
 * Services differ in what they accept, so the request adapts: it asks for a
 * schema-constrained answer first, then plain JSON mode, then JSON described
 * in the instructions only, and drops optional parameters a service rejects.
 * What works is remembered per address and model. Whatever the service
 * returns, Zod validates it, with one corrective retry, exactly as for Claude.
 *
 * The key is read through a callback on every call and is never logged,
 * put in a status, or returned to the browser.
 */

export type ModelMap = Partial<Record<ModelChoice, string | null>>;

export interface OpenAiCompatibleOptions {
  apiKey: () => string | null;
  /** The service's base address, e.g. https://api.openai.com/v1. */
  baseUrl: () => string | null;
  /** The model for each choice; only "sonnet" (balanced) is required, the others fall back to it. */
  models: () => ModelMap;
  /** A display name; derived from the address when absent. */
  serviceName?: () => string | null;
  /** Send the effort setting as `reasoning_effort` (for reasoning models). Default false. */
  reasoningEffort?: () => boolean;
  maxConcurrent: number;
  observer?: AiCallObserver;
  /** Server log. Provider error text is logged here, with credentials removed, and never sent to a browser. */
  log?: Pick<Console, 'warn'>;
  label?: string;
  /** Test hooks. */
  fetch?: typeof fetch;
  maxRetries?: number;
  retryDelayMs?: number;
}

const MAX_PROMPT_CHARS = 600_000;
const STATUS_TTL_MS = 60_000;
const MAX_LISTED_MODELS = 1000;

/** Known services by host, for a friendly name. */
const KNOWN_HOSTS: Array<[RegExp, string]> = [
  [/(^|\.)openai\.com$/, 'OpenAI'],
  [/(^|\.)openrouter\.ai$/, 'OpenRouter'],
  [/(^|\.)groq\.com$/, 'Groq'],
  [/(^|\.)deepseek\.com$/, 'DeepSeek'],
  [/(^|\.)mistral\.ai$/, 'Mistral'],
  [/(^|\.)together\.(xyz|ai)$/, 'Together AI'],
  [/(^|\.)x\.ai$/, 'xAI'],
  [/(^|\.)fireworks\.ai$/, 'Fireworks AI'],
  [/(^|\.)perplexity\.ai$/, 'Perplexity'],
  [/^generativelanguage\.googleapis\.com$/, 'Gemini'],
  [/(^|\.)openai\.azure\.com$/, 'Azure OpenAI'],
  [/(^|\.)anthropic\.com$/, 'Claude'],
];

export function serviceNameFor(baseUrl: string | null): string {
  if (!baseUrl) return 'AI service';
  try {
    const url = new URL(baseUrl);
    for (const [re, name] of KNOWN_HOSTS) if (re.test(url.hostname)) return name;
    if (isLoopbackUrl(baseUrl)) {
      if (url.port === '11434') return 'Ollama';
      if (url.port === '1234') return 'LM Studio';
      return 'Local AI server';
    }
    return url.hostname;
  } catch {
    return 'AI service';
  }
}

/**
 * What one address and model has refused, learned from its answers. Only
 * refusals are remembered, so a setting changed in Settings (sending the
 * effort) takes effect on the next call.
 */
interface Learned {
  /** 0: response_format json_schema · 1: response_format json_object · 2: no response_format. */
  format: 0 | 1 | 2;
  usage: boolean;
  effortRejected: boolean;
  /** How an output limit is sent when one is needed, and the largest the service accepts. */
  tokenParam: 'max_tokens' | 'max_completion_tokens' | null;
  tokenCap: number | null;
}

/** One request's shape: what is learned, plus this call's choices. */
interface Shape extends Learned {
  effort: boolean;
  /** An output limit, sent only after an answer was cut off without one. */
  tokens: number | null;
}

/** The output limit asked for after an answer was cut off: room for the largest result. */
const RETRY_OUTPUT_TOKENS = 32_000;
const START: Learned = { format: 0, usage: true, effortRejected: false, tokenParam: 'max_tokens', tokenCap: null };

interface Completion {
  content: string;
  refusal: string;
  finish: string | null;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
}

/** An error the service reported part-way through its answer, with the HTTP-style status it gave, if any. */
class StreamFailure extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null) {
    super(message);
    this.status = status;
  }
}

/** A request the service turned down as malformed: something in the request's shape, not the person's input. */
class Rejected extends Error {
  readonly status: number;
  readonly detail: string;
  constructor(status: number, detail: string) {
    super(`HTTP ${status}`);
    this.status = status;
    this.detail = detail;
  }
}

export class OpenAiCompatibleProvider implements AiProvider {
  readonly id = 'openai-compatible';
  private readonly opts: OpenAiCompatibleOptions;
  private readonly semaphore: Semaphore;
  private readonly inflight = new Set<AbortController>();
  private readonly learned = new Map<string, Learned>();
  private cached: { value: ProviderStatus; at: number; key: string } | null = null;
  private listed: { key: string; ids: string[] } | null = null;
  private shuttingDown = false;

  constructor(opts: OpenAiCompatibleOptions) {
    this.opts = opts;
    this.semaphore = new Semaphore(Math.max(1, opts.maxConcurrent));
  }

  get label(): string {
    return this.opts.label ?? `${this.service()} (OpenAI-compatible)`;
  }

  service(): string {
    return this.opts.serviceName?.()?.trim() || serviceNameFor(this.base());
  }

  serviceKey(): string {
    const base = this.base();
    try {
      return base ? `openai-compatible:${new URL(base).host}` : 'openai-compatible';
    } catch {
      return 'openai-compatible';
    }
  }

  private base(): string | null {
    return this.opts.baseUrl()?.trim().replace(/\/+$/, '') || null;
  }

  private modelMap(): Record<ModelChoice, string> | null {
    const m = this.opts.models();
    const balanced = m.sonnet?.trim();
    if (!balanced) return null;
    return { sonnet: balanced, opus: m.opus?.trim() || balanced, haiku: m.haiku?.trim() || balanced };
  }

  private headers(): Record<string, string> {
    const key = this.opts.apiKey();
    return { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(key ? { authorization: `Bearer ${key}` } : {}) };
  }

  private fetchImpl(): typeof fetch {
    return this.opts.fetch ?? fetch;
  }

  /** What stops this connection from working before any request is made. */
  private configProblem(): AiError | null {
    const svc = this.service();
    const base = this.base();
    if (!base) return serviceError(svc, 'AI_NOT_AUTHENTICATED', { message: 'No address is set for the AI service.', action: 'Enter the service’s address in Settings → AI connection.' });
    if (!this.modelMap()) return serviceError(svc, 'AI_MODEL_UNAVAILABLE', { message: 'No model is chosen for the AI service.', action: 'Enter a model name in Settings → AI connection.' });
    if (!this.opts.apiKey() && !isLoopbackUrl(base)) {
      return serviceError(svc, 'AI_NOT_AUTHENTICATED', { message: `No API key is set for ${svc}.`, action: 'Add the key in Settings → AI connection.' });
    }
    return null;
  }

  async status(opts: { refresh?: boolean } = {}): Promise<ProviderStatus> {
    const base = this.base();
    const status: ProviderStatus = {
      provider: this.id,
      label: this.label,
      installed: true,
      version: null,
      binary: null,
      loggedIn: false,
      authMethod: 'api_key',
      subscriptionType: null,
      // A model on this computer costs nothing per request; a remote service usually bills per token.
      paidUsage: !(base && isLoopbackUrl(base)),
      ready: false,
      problems: [],
      checkedAt: new Date().toISOString(),
      service: this.service(),
      models: this.modelMap(),
    };
    const problem = this.configProblem();
    if (problem) {
      status.loggedIn = problem.code !== 'AI_NOT_AUTHENTICATED';
      status.problems.push(problemFrom(problem));
      return status;
    }
    const cacheKey = `${this.opts.apiKey() ?? ''}\u0000${base}\u0000${JSON.stringify(status.models)}`;
    if (!opts.refresh && this.cached && this.cached.key === cacheKey && Date.now() - this.cached.at < STATUS_TTL_MS) return this.cached.value;
    if (!opts.refresh) {
      // Without an explicit check, a complete configuration counts as ready; a bad key is reported by the first real call.
      const value = { ...status, loggedIn: true, ready: true };
      this.cached = { value, at: Date.now(), key: cacheKey };
      return value;
    }
    const checked = await this.check(status);
    this.cached = { value: checked, at: Date.now(), key: cacheKey };
    return checked;
  }

  /** Listing the models costs nothing and proves the address and key work. */
  private async check(status: ProviderStatus): Promise<ProviderStatus> {
    const svc = status.service!;
    try {
      const ids = await this.fetchModels(15_000);
      const out = { ...status, loggedIn: true, ready: true };
      const missing = ids.length > 0 ? [...new Set(Object.values(status.models ?? {}))].filter((m) => !ids.includes(m)) : [];
      if (missing.length > 0) {
        out.problems = [{ code: 'AI_MODEL_NOT_LISTED', message: `${svc} doesn’t list ${missing.map((m) => `“${m}”`).join(', ')}.`, action: 'Check the spelling against the list in Settings → AI connection. Requests may fail.' }];
      }
      return out;
    } catch (err) {
      const mapped = err instanceof AiError ? err : this.networkError(err);
      if (err instanceof Rejected && err.status === 404) {
        // Some services have no model list; the address may still be right.
        return {
          ...status,
          loggedIn: true,
          ready: true,
          problems: [{ code: 'AI_NO_MODEL_LIST', message: `${svc} has no model list at this address.`, action: 'If requests fail, check the address: it usually ends in /v1.' }],
        };
      }
      return { ...status, loggedIn: mapped.code !== 'AI_NOT_AUTHENTICATED', ready: false, problems: [problemFrom(mapped)] };
    }
  }

  /** The service's model names, for choosing in Settings. Empty when it has no list. */
  async listModels(): Promise<string[]> {
    const key = `${this.opts.apiKey() ?? ''}\u0000${this.base()}`;
    if (this.listed?.key === key) return this.listed.ids;
    const problem = this.configProblem();
    if (problem && problem.code === 'AI_NOT_AUTHENTICATED') throw problem;
    try {
      const ids = await this.fetchModels(15_000);
      this.listed = { key, ids };
      return ids;
    } catch (err) {
      if (err instanceof Rejected && err.status === 404) return [];
      throw err instanceof AiError ? err : this.networkError(err);
    }
  }

  private async fetchModels(timeoutMs: number): Promise<string[]> {
    const base = this.base();
    if (!base) throw this.configProblem()!;
    const res = await this.fetchImpl()(`${base}/models`, { headers: this.headers(), signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    if (!res.ok) throw this.httpError(res.status, text, null);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return [];
    }
    const data = (body as { data?: unknown; models?: unknown })?.data ?? (body as { models?: unknown })?.models;
    if (!Array.isArray(data)) return [];
    return data
      .map((m: unknown) => (typeof m === 'string' ? m : typeof (m as { id?: unknown })?.id === 'string' ? (m as { id: string }).id : null))
      .filter((m): m is string => !!m && m.length <= 200)
      .slice(0, MAX_LISTED_MODELS)
      .sort();
  }

  async generate<T>(req: StructuredRequest<T>): Promise<StructuredResponse<T>> {
    if (this.shuttingDown) throw new AiError('AI_CANCELLED', { message: 'Perfect Suit is shutting down.' });
    const svc = this.service();
    if (req.prompt.length + req.system.length > MAX_PROMPT_CHARS) throw serviceError(svc, 'AI_INPUT_TOO_LARGE');
    const started = Date.now();
    let attempts = 0;
    let model: string | null = null;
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
        costEstimateUsd: null,
      });
    };
    try {
      const problem = this.configProblem();
      if (problem) throw problem;
      const modelId = this.modelMap()![req.model];
      model = modelId;
      const schema = toCliJsonSchema(req.schema as z.ZodType);
      const release = await this.semaphore.acquire(req.signal);
      try {
        let prompt = req.prompt;
        let tokens: number | null = null;
        for (;;) {
          attempts++;
          const done = await this.complete(req, modelId, schema, prompt, tokens);
          model = done.model ?? modelId;
          if (done.outputTokens !== null) outputTokens = (outputTokens ?? 0) + done.outputTokens;
          if (done.refusal.trim() || done.finish === 'content_filter') throw serviceError(svc, 'AI_REFUSED');
          if (done.finish === 'length' && tokens === null && attempts < 3) {
            // Some services stop at a small default when no limit is sent; ask once more with room for the whole answer.
            tokens = RETRY_OUTPUT_TOKENS;
            continue;
          }
          if (done.finish === 'length') {
            throw serviceError(svc, 'AI_BAD_OUTPUT', { message: `${svc}’s answer was cut off before it was complete.`, action: 'Choose a model with a longer output limit in Settings → AI connection.' });
          }
          const value = parseJsonAnswer(done.content);
          const parsed = value === undefined ? null : req.schema.safeParse(value);
          if (parsed?.success) {
            observe(true, null);
            return { data: parsed.data, meta: { provider: this.id, model, durationMs: Date.now() - started, outputTokens, costEstimateUsd: null, attempts } };
          }
          if (attempts >= 2) throw serviceError(svc, 'AI_BAD_OUTPUT');
          const issues = parsed ? formatIssues(parsed.error) : '- (root): the answer was not one valid JSON object';
          prompt = `${req.prompt}\n\n<validation_feedback>\nYour previous JSON result failed validation:\n${issues}\nReturn a complete, corrected JSON object.\n</validation_feedback>`;
        }
      } finally {
        release();
      }
    } catch (err) {
      const mapped = err instanceof AiError ? err : this.networkError(err);
      if (mapped.code === 'AI_NOT_AUTHENTICATED') this.cached = null;
      observe(false, mapped.code);
      throw mapped;
    }
  }

  /** One answer, adapting the request's shape to what this service accepts. */
  private async complete(req: StructuredRequest<unknown>, modelId: string, schema: Record<string, unknown>, prompt: string, tokens: number | null): Promise<Completion> {
    const key = `${this.base()}\u0000${modelId}`;
    for (;;) {
      const learned = this.learned.get(key) ?? START;
      const shape: Shape = {
        ...learned,
        effort: (this.opts.reasoningEffort?.() ?? false) && !learned.effortRejected,
        tokens: tokens !== null && learned.tokenParam ? Math.min(tokens, learned.tokenCap ?? tokens) : null,
      };
      try {
        return await this.send(req, modelId, schema, prompt, shape);
      } catch (err) {
        if (!(err instanceof Rejected)) throw err;
        const next = relax(shape, err.detail);
        const detail = redactSecrets(err.detail, [this.opts.apiKey()]).slice(0, 400);
        if (!next) {
          this.opts.log?.warn(`${this.service()} refused ${req.task} (${modelId}): HTTP ${err.status} ${detail}`);
          throw serviceError(this.service(), 'AI_FAILED', { details: { apiStatus: err.status } });
        }
        this.opts.log?.warn(`${this.service()} refused a request shape for ${modelId} (HTTP ${err.status} ${detail}); retrying with ${describe(next, learned)}.`);
        this.learned.set(key, next);
      }
    }
  }

  private async send(req: StructuredRequest<unknown>, modelId: string, schema: Record<string, unknown>, prompt: string, shape: Shape): Promise<Completion> {
    const instructions =
      shape.format === 0
        ? `${req.system}\n\nReply with one JSON object only: no prose, no code fences.`
        : `${req.system}\n\nReply with one JSON object only: no prose, no code fences. It must match this JSON Schema:\n${JSON.stringify(schema)}`;
    const body: Record<string, unknown> = {
      model: modelId,
      messages: [
        { role: 'system', content: instructions },
        { role: 'user', content: prompt },
      ],
      stream: true,
      ...(shape.usage ? { stream_options: { include_usage: true } } : {}),
      ...(shape.effort ? { reasoning_effort: req.effort } : {}),
      ...(shape.tokens !== null && shape.tokenParam ? { [shape.tokenParam]: shape.tokens } : {}),
      ...(shape.format === 0 ? { response_format: { type: 'json_schema', json_schema: { name: 'result', strict: false, schema } } } : {}),
      ...(shape.format === 1 ? { response_format: { type: 'json_object' } } : {}),
    };
    const maxRetries = this.opts.maxRetries ?? 2;
    for (let attempt = 0; ; attempt++) {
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
      try {
        // Streamed, so the response starts at once and a long answer never meets a waiting-for-headers limit.
        const res = await this.fetchImpl()(`${this.base()}/chat/completions`, { method: 'POST', headers: this.headers(), body: JSON.stringify(body), signal: controller.signal });
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          const err = this.httpError(res.status, text, modelId, shape.tokens !== null);
          if (err instanceof AiError && transient(res.status, text) && attempt < maxRetries) {
            await this.pause(attempt, res.headers.get('retry-after'), req.signal);
            continue;
          }
          throw err;
        }
        return await readCompletion(res);
      } catch (err) {
        if (err instanceof AiError || err instanceof Rejected) throw err;
        if (err instanceof StreamFailure) {
          this.opts.log?.warn(`${this.service()} failed part-way through ${req.task} (${modelId}): ${redactSecrets(err.message, [this.opts.apiKey()]).slice(0, 400)}`);
          // A router's upstream timing out or being busy mid-answer is as passing as the same status before the answer began.
          if (err.status !== null && transient(err.status, err.message) && attempt < maxRetries && !req.signal?.aborted) {
            await this.pause(attempt, null, req.signal);
            continue;
          }
          if (err.status === 429) throw this.rateLimited(modelId, err.message);
          if (err.status !== null && err.status >= 500) throw serviceError(this.service(), 'AI_OVERLOADED');
          throw serviceError(this.service(), 'AI_FAILED');
        }
        if (timedOut) throw serviceError(this.service(), 'AI_TIMEOUT');
        if (req.signal?.aborted || this.shuttingDown) throw new AiError('AI_CANCELLED');
        if (attempt < maxRetries) {
          await this.pause(attempt, null, req.signal);
          continue;
        }
        throw this.networkError(err);
      } finally {
        clearTimeout(timer);
        req.signal?.removeEventListener('abort', onAbort);
        this.inflight.delete(controller);
      }
    }
  }

  private async pause(attempt: number, retryAfter: string | null, signal?: AbortSignal): Promise<void> {
    const asked = retryAfter ? Number(retryAfter) * 1000 : NaN;
    const ms = Number.isFinite(asked) && asked > 0 ? Math.min(asked, 20_000) : (this.opts.retryDelayMs ?? 1000) * 2 ** attempt;
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(t);
          reject(new AiError('AI_CANCELLED'));
        },
        { once: true },
      );
    });
  }

  /**
   * A free model's limit is shared by everyone using it, so waiting a minute may not help
   * and nothing the person did caused it; say so, rather than the usual advice.
   */
  private rateLimited(modelId: string | null, text: string): AiError {
    const svc = this.service();
    if (modelId?.endsWith(':free') || /shared_pool|rate-limited upstream/i.test(text)) {
      return serviceError(svc, 'AI_RATE_LIMITED', {
        message: `The free model “${modelId ?? 'you chose'}” is at its limit right now.`,
        action: `Free models on ${svc} share one limit with everyone using them, so this isn’t caused by your requests. Try again in a few minutes, pick another model in Settings → AI connection, or add credit and use a paid model.`,
      });
    }
    return serviceError(svc, 'AI_RATE_LIMITED');
  }

  /** An HTTP failure as the app's own error, or a Rejected when the request's shape may be what the service objects to. */
  private httpError(status: number, text: string, modelId: string | null, sentTokens = false): AiError | Rejected {
    const svc = this.service();
    const detail = errorDetail(text);
    if (status === 401 || status === 403) {
      return serviceError(svc, 'AI_NOT_AUTHENTICATED', { message: `The ${svc} API key was not accepted.`, action: 'Check the key in Settings → AI connection, then click "Check again".' });
    }
    if (status === 402 || /insufficient_quota|credit|billing/i.test(detail.code)) {
      return serviceError(svc, 'AI_USAGE_LIMIT', { message: `The ${svc} account is out of credit.`, action: `Add credit or raise the spend limit with ${svc}, then try again.` });
    }
    if (status === 429) return this.rateLimited(modelId, text);
    if (status === 404) {
      if (!modelId) return new Rejected(404, detail.message);
      return serviceError(svc, 'AI_MODEL_UNAVAILABLE', {
        message: `${svc} has no model called “${modelId}” (or the address is wrong).`,
        action: 'Check the model names and the address in Settings → AI connection.',
      });
    }
    if (status === 408) return serviceError(svc, 'AI_TIMEOUT');
    const said = `${detail.code} ${detail.message}`;
    if (status === 400 || status === 422) {
      // Not about the request's shape: no other shape would help.
      if (/invalid_prompt|content[_ ]?(policy|filter|management)|flagged|safety system|moderation/i.test(said)) return serviceError(svc, 'AI_REFUSED');
      if (modelId && /not a valid model|invalid model|no such model|unknown model|model.{0,40}(not found|does not exist|is not supported|not available)/i.test(said)) {
        return serviceError(svc, 'AI_MODEL_UNAVAILABLE', { message: `${svc} has no model called “${modelId}”.`, action: 'Check the model names in Settings → AI connection.' });
      }
      // A limit too large for the model reads like a context error; let the shape adapt instead.
      if (sentTokens && /max_tokens|max_completion_tokens|completion|output tokens/i.test(said)) return new Rejected(status, said.trim());
    }
    if (status === 413 || /context.{0,24}(length|window|limit)|maximum context|too many tokens|prompt is too long|reduce the length|input.{0,20}too long/i.test(detail.message)) {
      return serviceError(svc, 'AI_INPUT_TOO_LARGE');
    }
    if (status === 400 || status === 422) return new Rejected(status, said.trim());
    if (status >= 500) return serviceError(svc, 'AI_OVERLOADED');
    this.opts.log?.warn(`${svc} answered HTTP ${status}: ${redactSecrets(detail.message, [this.opts.apiKey()]).slice(0, 400)}`);
    return serviceError(svc, 'AI_FAILED', { details: { apiStatus: status } });
  }

  private networkError(err: unknown): AiError {
    if (err instanceof Rejected) return serviceError(this.service(), 'AI_FAILED', { details: { apiStatus: err.status } });
    if ((err as Error)?.name === 'TimeoutError') return serviceError(this.service(), 'AI_TIMEOUT');
    return serviceError(this.service(), 'AI_FAILED', {
      message: `Could not reach ${this.service()}.`,
      action: 'Check the internet connection and the address in Settings → AI connection, then try again.',
      cause: err,
    });
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    for (const c of this.inflight) c.abort();
  }
}

/** What to remember after a rejection, or null when there is nothing left to drop. */
function relax(shape: Shape, detail: string): Learned | null {
  const { effort: _effort, tokens: _tokens, ...learned } = shape;
  // The error text is only a hint for which part to change first; without one, drop in a fixed order.
  if (shape.usage && /stream_options|include_usage/i.test(detail)) return { ...learned, usage: false };
  if (shape.effort && /reasoning/i.test(detail)) return { ...learned, effortRejected: true };
  if (shape.tokens !== null && /max_tokens|max_completion_tokens|completion|output tokens/i.test(detail)) {
    // "the valid range of max_tokens is [1, 8192]": use the largest limit it names.
    const named = [...detail.matchAll(/\d[\d,]*/g)].map((m) => Number(m[0].replace(/,/g, ''))).filter((n) => n >= 1024 && n < shape.tokens!);
    if (named.length > 0) return { ...learned, tokenCap: Math.max(...named) };
    if (shape.tokenParam === 'max_tokens') return { ...learned, tokenParam: 'max_completion_tokens' };
    return { ...learned, tokenParam: null };
  }
  if (shape.format < 2 && /response_format|json_schema|json_object|schema|structured|json mode/i.test(detail)) return { ...learned, format: (shape.format + 1) as Learned['format'] };
  if (shape.format < 2) return { ...learned, format: (shape.format + 1) as Learned['format'] };
  if (shape.effort) return { ...learned, effortRejected: true };
  if (shape.usage) return { ...learned, usage: false };
  if (shape.tokens !== null && shape.tokenParam) return { ...learned, tokenParam: null };
  return null;
}

function describe(next: Learned, prev: Learned): string {
  if (next.format !== prev.format) return ['a JSON schema', 'JSON mode', 'JSON described in the instructions'][next.format]!;
  if (next.effortRejected !== prev.effortRejected) return 'no reasoning effort';
  if (next.tokenCap !== prev.tokenCap) return `an output limit of ${next.tokenCap}`;
  if (next.tokenParam !== prev.tokenParam) return next.tokenParam ? `the output limit sent as ${next.tokenParam}` : 'no output limit';
  return 'no usage report';
}

function transient(status: number, text: string): boolean {
  if (status === 429) return !/insufficient_quota/i.test(text);
  return status === 500 || status === 502 || status === 503 || status === 504 || status === 529;
}

function errorDetail(text: string): { code: string; message: string } {
  try {
    const body = JSON.parse(text) as { error?: { message?: unknown; code?: unknown; type?: unknown } | string; message?: unknown };
    const e = body.error;
    if (typeof e === 'string') return { code: '', message: e };
    return {
      code: [e?.code, e?.type].filter((v) => typeof v === 'string').join(' '),
      message: String(e?.message ?? body.message ?? '').slice(0, 2000),
    };
  } catch {
    return { code: '', message: text.slice(0, 2000) };
  }
}

/** Reads a streamed completion; a service that ignores `stream` and answers with one JSON body is read too. */
async function readCompletion(res: Response): Promise<Completion> {
  const out: Completion = { content: '', refusal: '', finish: null, model: null, inputTokens: null, outputTokens: null };
  const absorb = (chunk: Record<string, unknown>): void => {
    if (chunk.error) {
      const code = Number((chunk.error as { code?: unknown })?.code);
      throw new StreamFailure(JSON.stringify(chunk.error).slice(0, 2000), Number.isInteger(code) && code >= 400 && code < 600 ? code : null);
    }
    if (typeof chunk.model === 'string') out.model = chunk.model;
    const usage = chunk.usage as { prompt_tokens?: number; completion_tokens?: number } | null | undefined;
    if (usage) {
      out.inputTokens = usage.prompt_tokens ?? out.inputTokens;
      out.outputTokens = usage.completion_tokens ?? out.outputTokens;
    }
    for (const choice of (chunk.choices as Array<Record<string, unknown>> | undefined) ?? []) {
      const part = (choice.delta ?? choice.message) as { content?: unknown; refusal?: unknown } | undefined;
      if (typeof part?.content === 'string') out.content += part.content;
      if (typeof part?.refusal === 'string') out.refusal += part.refusal;
      if (typeof choice.finish_reason === 'string') out.finish = choice.finish_reason;
    }
  };
  const type = res.headers.get('content-type') ?? '';
  if (!type.includes('text/event-stream') || !res.body) {
    const text = await res.text();
    try {
      absorb(JSON.parse(text) as Record<string, unknown>);
    } catch (err) {
      if (err instanceof StreamFailure) throw err;
      // Not JSON either: perhaps an event stream without its content type.
      for (const line of text.split('\n')) absorbLine(line, absorb);
    }
    return out;
  }
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const bytes of res.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(bytes, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      absorbLine(line, absorb);
    }
  }
  absorbLine(buffer, absorb);
  return out;
}

function absorbLine(raw: string, absorb: (chunk: Record<string, unknown>) => void): void {
  const line = raw.trim();
  if (!line.startsWith('data:')) return;
  const data = line.slice(5).trim();
  if (!data || data === '[DONE]') return;
  let chunk: Record<string, unknown>;
  try {
    chunk = JSON.parse(data) as Record<string, unknown>;
  } catch {
    return;
  }
  absorb(chunk);
}

/**
 * The JSON object in an answer. Reasoning models served through routers or
 * local servers often put their thinking in <think> tags first, and some
 * models wrap JSON in a code fence; both are removed.
 */
export function parseJsonAnswer(text: string): unknown {
  let t = text.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  if (fence) t = fence[1]!.trim();
  try {
    return JSON.parse(t);
  } catch {
    const start = t.indexOf('{');
    const end = t.lastIndexOf('}');
    if (start < 0 || end <= start) return undefined;
    try {
      return JSON.parse(t.slice(start, end + 1));
    } catch {
      return undefined;
    }
  }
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
