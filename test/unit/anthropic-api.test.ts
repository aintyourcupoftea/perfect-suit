import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AnthropicApiProvider } from '../../src/server/ai/anthropic-api.ts';
import { AiError } from '../../src/server/ai/errors.ts';

const Schema = z.object({ status: z.literal('ready'), note: z.string().max(40) });
const KEY = 'sk-ant-test-0123456789abcdef';

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

/** A Messages stream as the API sends it: one text block, then the stop reason. */
function sse(text: string, opts: { stop?: string; model?: string } = {}): string {
  const events: Array<[string, unknown]> = [
    ['message_start', { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: opts.model ?? 'claude-sonnet-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 120, output_tokens: 1 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: opts.stop ?? 'end_turn', stop_sequence: null }, usage: { output_tokens: 42 } }],
    ['message_stop', { type: 'message_stop' }],
  ];
  return events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('');
}

type Reply = { status: number; body: string; stream?: boolean };

function fakeApi(replies: Array<Reply | ((sent: Sent) => Reply)>) {
  const sent: Sent[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const entry: Sent = { url: String(input), headers, body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null };
    sent.push(entry);
    const next = replies.shift();
    if (!next) throw new Error('no more scripted replies');
    const r = typeof next === 'function' ? next(entry) : next;
    return new Response(r.body, {
      status: r.status,
      headers: { 'content-type': r.stream === false || r.status >= 400 ? 'application/json' : 'text/event-stream', 'request-id': 'req_test' },
    });
  }) as typeof fetch;
  return { sent, fetchImpl };
}

const ok = (value: unknown, opts: { stop?: string } = {}): Reply => ({ status: 200, body: sse(JSON.stringify(value), opts) });
const apiError = (status: number, type: string, message = 'nope'): Reply => ({ status, body: JSON.stringify({ type: 'error', error: { type, message } }) });

function provider(replies: Array<Reply | ((sent: Sent) => Reply)>, opts: { key?: string | null; fallbacks?: boolean } = {}) {
  const api = fakeApi(replies);
  const calls: Array<{ ok: boolean; errorCode: string | null; model: string | null }> = [];
  const p = new AnthropicApiProvider({
    apiKey: () => (opts.key === undefined ? KEY : opts.key),
    maxConcurrent: 2,
    fetch: api.fetchImpl,
    maxRetries: 0,
    refusalFallbacks: opts.fallbacks,
    observer: (r) => calls.push({ ok: r.ok, errorCode: r.errorCode, model: r.model }),
  });
  return { p, sent: api.sent, calls };
}

const request = (extra: Partial<Parameters<AnthropicApiProvider['generate']>[0]> = {}) => ({
  task: 'self-test' as const,
  system: 'SYSTEM PROMPT TEXT',
  prompt: 'USER DATA',
  schema: Schema,
  model: 'sonnet' as const,
  effort: 'low' as const,
  timeoutMs: 20_000,
  ...extra,
});

async function expectCode(promise: Promise<unknown>, code: string): Promise<AiError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).code).toBe(code);
    return err as AiError;
  }
  throw new Error(`expected ${code}`);
}

describe('AnthropicApiProvider', () => {
  it('sends a structured, streamed request and returns the validated result', async () => {
    const { p, sent, calls } = provider([ok({ status: 'ready', note: 'five words about tailoring suits' })]);
    const res = await p.generate(request());
    expect(res.data).toEqual({ status: 'ready', note: 'five words about tailoring suits' });
    expect(res.meta.model).toBe('claude-sonnet-5-5');
    expect(res.meta.outputTokens).toBe(42);
    expect(calls).toEqual([{ ok: true, errorCode: null, model: 'claude-sonnet-5-5' }]);

    const body = sent[0]!.body!;
    expect(sent[0]!.url).toBe('https://api.anthropic.com/v1/messages');
    // This SDK sends the key as a bearer credential.
    expect(sent[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(body.model).toBe('claude-sonnet-5-5');
    expect(body.stream).toBe(true);
    expect(body.thinking).toEqual({ type: 'adaptive' });
    expect((body.output_config as { effort: string }).effort).toBe('low');
    expect((body.output_config as { format: { type: string } }).format.type).toBe('json_schema');
    expect(body.system).toEqual([{ type: 'text', text: 'SYSTEM PROMPT TEXT', cache_control: { type: 'ephemeral' } }]);
    expect(body.messages).toEqual([{ role: 'user', content: 'USER DATA' }]);
    // Refusals fall back server side on Sonnet and Opus.
    expect(body.fallbacks).toBe('default');
    expect(sent[0]!.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01');
  });

  it('maps each model choice to its API model and leaves fallbacks off for Haiku', async () => {
    const { p, sent } = provider([ok({ status: 'ready', note: 'a' }), ok({ status: 'ready', note: 'b' })]);
    await p.generate(request({ model: 'opus', effort: 'high' }));
    await p.generate(request({ model: 'haiku' }));
    expect(sent[0]!.body!.model).toBe('claude-opus-5-5');
    expect((sent[0]!.body!.output_config as { effort: string }).effort).toBe('high');
    expect(sent[1]!.body!.model).toBe('claude-haiku-5-5');
    expect(sent[1]!.body!.fallbacks).toBeUndefined();
  });

  it('retries once with validation feedback, then gives up', async () => {
    const { p, sent } = provider([ok({ status: 'ready', note: 'x'.repeat(80) }), ok({ status: 'ready', note: 'short' })]);
    const res = await p.generate(request());
    expect((res.data as { note: string }).note).toBe('short');
    expect(res.meta.attempts).toBe(2);
    expect(JSON.stringify(sent[1]!.body!.messages)).toContain('validation_feedback');

    const twice = provider([ok({ status: 'nope' }), ok({ status: 'nope' })]);
    await expectCode(twice.p.generate(request()), 'AI_BAD_OUTPUT');
  });

  it('reports refusals and cut-off answers', async () => {
    await expectCode(provider([ok({}, { stop: 'refusal' })]).p.generate(request()), 'AI_REFUSED');
    await expectCode(provider([ok({}, { stop: 'max_tokens' })]).p.generate(request()), 'AI_BAD_OUTPUT');
  });

  it('maps API errors to the app’s codes without passing their text on', async () => {
    const cases: Array<[Reply, string]> = [
      [apiError(401, 'authentication_error', 'invalid x-api-key'), 'AI_NOT_AUTHENTICATED'],
      [apiError(403, 'permission_error'), 'AI_NOT_AUTHENTICATED'],
      [apiError(429, 'rate_limit_error'), 'AI_RATE_LIMITED'],
      [apiError(529, 'overloaded_error'), 'AI_OVERLOADED'],
      [apiError(404, 'not_found_error'), 'AI_MODEL_UNAVAILABLE'],
      [apiError(413, 'request_too_large'), 'AI_INPUT_TOO_LARGE'],
      [apiError(400, 'invalid_request_error', 'prompt is too long: 2000000 tokens'), 'AI_INPUT_TOO_LARGE'],
      [apiError(400, 'invalid_request_error', 'something else'), 'AI_FAILED'],
    ];
    for (const [reply, code] of cases) {
      const err = await expectCode(provider([reply]).p.generate(request()), code);
      expect(err.message).not.toContain('x-api-key');
      expect(JSON.stringify(err.toBody())).not.toContain(KEY);
    }
  });

  it('logs a refusal it has no code for on the server, and tells people only to try again', async () => {
    const api = fakeApi([apiError(400, 'invalid_request_error', 'output_config.format.schema: too many optional properties')]);
    const warned: string[] = [];
    const p = new AnthropicApiProvider({ apiKey: () => KEY, maxConcurrent: 1, fetch: api.fetchImpl, maxRetries: 0, log: { warn: (m: string) => void warned.push(m) } });
    const err = await expectCode(p.generate(request()), 'AI_FAILED');
    expect(warned.join('\n')).toContain('too many optional properties');
    expect(warned.join('\n')).not.toContain(KEY);
    expect(`${err.message} ${err.action}`).not.toMatch(/terminal|`claude/);
    expect(JSON.stringify(err.toBody())).not.toContain('optional properties');
  });

  it('counts a gateway as its own recipient for the privacy notice', async () => {
    const direct = new AnthropicApiProvider({ apiKey: () => KEY, maxConcurrent: 1 });
    expect(direct.serviceKey()).toBe('anthropic');
    expect((await direct.status()).service).toBe('Claude');
    const gateway = new AnthropicApiProvider({ apiKey: () => KEY, baseUrl: () => 'https://llm-gateway.example.com', maxConcurrent: 1 });
    expect(gateway.serviceKey()).toBe('anthropic:llm-gateway.example.com');
    expect((await gateway.status()).service).toBe('llm-gateway.example.com');
  });

  it('needs a key, and never sends a request without one', async () => {
    const { p, sent } = provider([], { key: null });
    await expectCode(p.generate(request()), 'AI_NOT_AUTHENTICATED');
    expect(sent).toHaveLength(0);
    const s = await p.status();
    expect(s.ready).toBe(false);
    expect(s.problems[0]!.code).toBe('AI_NOT_AUTHENTICATED');
  });

  it('checks the key on request, and never puts it in the status', async () => {
    const good = provider([{ status: 200, stream: false, body: JSON.stringify({ id: 'claude-sonnet-5-5', type: 'model', display_name: 'Sonnet', created_at: '2026-01-01T00:00:00Z' }) }]);
    const s = await good.p.status({ refresh: true });
    expect(s.ready).toBe(true);
    expect(good.sent[0]!.url).toContain('/v1/models/claude-sonnet-5-5');
    expect(JSON.stringify(s)).not.toContain(KEY);

    const bad = provider([apiError(401, 'authentication_error')]);
    const b = await bad.p.status({ refresh: true });
    expect(b.ready).toBe(false);
    expect(b.loggedIn).toBe(false);
    expect(b.problems[0]!.code).toBe('AI_NOT_AUTHENTICATED');
  });

  it('cancels and times out', async () => {
    const slowFetch = (async (_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      })) as typeof fetch;
    const p = new AnthropicApiProvider({ apiKey: () => KEY, maxConcurrent: 1, fetch: slowFetch, maxRetries: 0 });
    await expectCode(p.generate(request({ timeoutMs: 50 })), 'AI_TIMEOUT');
    const controller = new AbortController();
    const pending = p.generate(request({ signal: controller.signal }));
    setTimeout(() => controller.abort(), 20);
    await expectCode(pending, 'AI_CANCELLED');
  });
});
