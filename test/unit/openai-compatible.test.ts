import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AiError } from '../../src/server/ai/errors.ts';
import { OpenAiCompatibleProvider, parseJsonAnswer, serviceNameFor } from '../../src/server/ai/openai-compatible.ts';
import { ProfileFactsSchema } from '../../src/shared/profile.ts';

const Schema = z.object({ status: z.literal('ready'), note: z.string().max(40) });
const KEY = 'sk-or-v1-test-0123456789abcdefWXYZ';
const BASE = 'https://openrouter.ai/api/v1';

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}
type Reply = { status: number; body: string; type?: string; headers?: Record<string, string> };

/** A Chat Completions stream as these services send it: content in pieces, then the finish reason and usage. */
function stream(content: string, opts: { finish?: string; model?: string; refusal?: string } = {}): string {
  const half = Math.ceil(content.length / 2);
  const chunks: unknown[] = [
    { id: 'c1', model: opts.model ?? 'test/model-a', choices: [{ index: 0, delta: { role: 'assistant', content: content.slice(0, half) } }] },
    { id: 'c1', model: opts.model ?? 'test/model-a', choices: [{ index: 0, delta: { content: content.slice(half), ...(opts.refusal ? { refusal: opts.refusal } : {}) } }] },
    { id: 'c1', model: opts.model ?? 'test/model-a', choices: [{ index: 0, delta: {}, finish_reason: opts.finish ?? 'stop' }] },
    { id: 'c1', choices: [], usage: { prompt_tokens: 100, completion_tokens: 30 } },
  ];
  return `: keep-alive\n\n${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('')}data: [DONE]\n\n`;
}

const ok = (value: unknown, opts: Parameters<typeof stream>[1] = {}): Reply => ({ status: 200, body: stream(typeof value === 'string' ? value : JSON.stringify(value), opts), type: 'text/event-stream' });
const fail = (status: number, message: string, code = ''): Reply => ({ status, body: JSON.stringify({ error: { message, code, type: 'invalid_request_error' } }) });

function fakeApi(replies: Array<Reply | ((s: Sent) => Reply)>) {
  const sent: Sent[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const entry: Sent = { url: String(input), method: init?.method ?? 'GET', headers, body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null };
    sent.push(entry);
    const next = replies.shift();
    if (!next) throw new Error('no more scripted replies');
    const r = typeof next === 'function' ? next(entry) : next;
    return new Response(r.body, { status: r.status, headers: { 'content-type': r.type ?? 'application/json', ...(r.headers ?? {}) } });
  }) as typeof fetch;
  return { sent, fetchImpl };
}

function provider(replies: Array<Reply | ((s: Sent) => Reply)>, opts: { key?: string | null; base?: string | null; models?: Record<string, string | null>; effort?: boolean | (() => boolean) } = {}) {
  const api = fakeApi(replies);
  const warnings: string[] = [];
  const calls: Array<{ ok: boolean; errorCode: string | null; model: string | null }> = [];
  const p = new OpenAiCompatibleProvider({
    apiKey: () => (opts.key === undefined ? KEY : opts.key),
    baseUrl: () => (opts.base === undefined ? BASE : opts.base),
    models: () => opts.models ?? { sonnet: 'test/model-a', opus: 'test/model-b', haiku: null },
    reasoningEffort: typeof opts.effort === 'function' ? opts.effort : () => (opts.effort as boolean | undefined) ?? false,
    maxConcurrent: 2,
    fetch: api.fetchImpl,
    maxRetries: 1,
    retryDelayMs: 1,
    log: { warn: (m: string) => void warnings.push(m) },
    observer: (r) => calls.push({ ok: r.ok, errorCode: r.errorCode, model: r.model }),
  });
  return { p, sent: api.sent, warnings, calls };
}

const request = (extra: Partial<Parameters<OpenAiCompatibleProvider['generate']>[0]> = {}) => ({
  task: 'self-test' as const,
  system: 'SYSTEM PROMPT TEXT',
  prompt: 'USER DATA',
  schema: Schema,
  model: 'sonnet' as const,
  effort: 'medium' as const,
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

describe('OpenAI-compatible provider', () => {
  it('streams a schema-constrained request to the chosen model with the key as a bearer token', async () => {
    const { p, sent, calls } = provider([ok({ status: 'ready', note: 'pressed and ready' })]);
    const res = await p.generate(request());
    expect(res.data).toEqual({ status: 'ready', note: 'pressed and ready' });
    expect(res.meta).toMatchObject({ provider: 'openai-compatible', model: 'test/model-a', outputTokens: 30, costEstimateUsd: null, attempts: 1 });
    const s = sent[0]!;
    expect(s.url).toBe(`${BASE}/chat/completions`);
    expect(s.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(s.body).toMatchObject({ model: 'test/model-a', stream: true, stream_options: { include_usage: true }, response_format: { type: 'json_schema', json_schema: { name: 'result', strict: false } } });
    expect(s.body).not.toHaveProperty('reasoning_effort');
    const messages = s.body!.messages as Array<{ role: string; content: string }>;
    expect(messages[0]).toMatchObject({ role: 'system' });
    expect(messages[0]!.content).toContain('SYSTEM PROMPT TEXT');
    expect(messages[0]!.content).toMatch(/JSON/);
    expect(messages[1]).toEqual({ role: 'user', content: 'USER DATA' });
    expect(calls).toEqual([{ ok: true, errorCode: null, model: 'test/model-a' }]);
  });

  it('maps the three choices to the configured models, falling back to the balanced one', async () => {
    const { p, sent } = provider([ok({ status: 'ready', note: 'a' }), ok({ status: 'ready', note: 'b' })]);
    await p.generate(request({ model: 'opus' }));
    await p.generate(request({ model: 'haiku' }));
    expect(sent.map((s) => s.body!.model)).toEqual(['test/model-b', 'test/model-a']);
  });

  it('sends the effort as reasoning_effort only when asked to', async () => {
    const { p, sent } = provider([ok({ status: 'ready', note: 'a' })], { effort: true });
    await p.generate(request({ effort: 'high' }));
    expect(sent[0]!.body!.reasoning_effort).toBe('high');
  });

  it('follows the effort setting on every call, remembering only that a service refused it', async () => {
    let on = false;
    const { p, sent } = provider(
      [ok({ status: 'ready', note: 'a' }), ok({ status: 'ready', note: 'b' }), fail(400, 'Unsupported parameter: reasoning_effort'), ok({ status: 'ready', note: 'c' }), ok({ status: 'ready', note: 'd' })],
      { effort: () => on },
    );
    await p.generate(request());
    on = true;
    await p.generate(request());
    expect(sent[0]!.body).not.toHaveProperty('reasoning_effort');
    expect(sent[1]!.body!.reasoning_effort).toBe('medium');
    // Another model that refuses it: left out from then on, for that model only.
    await p.generate(request({ model: 'opus' }));
    await p.generate(request({ model: 'opus' }));
    expect(sent[2]!.body!.reasoning_effort).toBe('medium');
    expect(sent[3]!.body).not.toHaveProperty('reasoning_effort');
    expect(sent[4]!.body).not.toHaveProperty('reasoning_effort');
  });

  it('asks again with room for the whole answer when one is cut off, within the limit a service names', async () => {
    const { p, sent } = provider([
      ok('{"status":"rea', { finish: 'length' }),
      fail(400, 'Invalid max_tokens value, the valid range of max_tokens is [1, 8192]'),
      ok({ status: 'ready', note: 'whole' }),
    ]);
    const res = await p.generate(request());
    expect((res.data as { note: string }).note).toBe('whole');
    expect(sent[0]!.body).not.toHaveProperty('max_tokens');
    expect(sent[1]!.body!.max_tokens).toBe(32_000);
    expect(sent[2]!.body!.max_tokens).toBe(8192);
    expect(sent[2]!.body!.response_format).toMatchObject({ type: 'json_schema' });
  });

  it('doesn’t try other request shapes for a content-policy block or an unknown model', async () => {
    const policy = provider([fail(400, 'Invalid prompt: your prompt was flagged as potentially violating our usage policy.', 'invalid_prompt')]);
    await expectCode(policy.p.generate(request()), 'AI_REFUSED');
    expect(policy.sent).toHaveLength(1);
    const model = provider([fail(400, 'vendor/typo is not a valid model ID')]);
    const err = await expectCode(model.p.generate(request()), 'AI_MODEL_UNAVAILABLE');
    expect(model.sent).toHaveLength(1);
    expect(err.message).toContain('test/model-a');
  });

  it('steps down to JSON mode, then to instructions only, when a service rejects structured output, and remembers it', async () => {
    const { p, sent, warnings } = provider([
      fail(400, 'response_format json_schema is not supported for this model'),
      fail(400, 'Invalid parameter: response_format'),
      ok({ status: 'ready', note: 'plain' }),
      ok({ status: 'ready', note: 'again' }),
    ]);
    await p.generate(request());
    expect(sent[1]!.body!.response_format).toEqual({ type: 'json_object' });
    expect(sent[2]!.body).not.toHaveProperty('response_format');
    // Without a schema in the request, it is described in the instructions.
    expect((sent[2]!.body!.messages as Array<{ content: string }>)[0]!.content).toContain('"status"');
    expect(warnings.join('\n')).toMatch(/JSON mode/);
    await p.generate(request());
    expect(sent).toHaveLength(4);
    expect(sent[3]!.body).not.toHaveProperty('response_format');
  });

  it('drops a parameter the service names in its rejection', async () => {
    const { p, sent } = provider([fail(400, "Unrecognized request argument supplied: stream_options"), ok({ status: 'ready', note: 'a' })]);
    await p.generate(request());
    expect(sent[1]!.body).not.toHaveProperty('stream_options');
    expect(sent[1]!.body!.response_format).toMatchObject({ type: 'json_schema' });
  });

  it('reads answers wrapped in thinking tags or code fences, and services that ignore streaming', async () => {
    expect(parseJsonAnswer('<think>first, the dates…</think>\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseJsonAnswer('Here it is: {"a":2} hope that helps')).toEqual({ a: 2 });
    expect(parseJsonAnswer('no json')).toBeUndefined();
    const { p } = provider([{ status: 200, body: JSON.stringify({ model: 'x', choices: [{ message: { content: '{"status":"ready","note":"whole"}' }, finish_reason: 'stop' }] }) }]);
    expect(((await p.generate(request())).data as { note: string }).note).toBe("whole");
  });

  it('retries once with the validation problems when the answer doesn’t fit the schema', async () => {
    const { p, sent } = provider([ok({ status: 'nearly', note: 'x' }), ok({ status: 'ready', note: 'fixed' })]);
    const res = await p.generate(request());
    expect(res.meta.attempts).toBe(2);
    expect((sent[1]!.body!.messages as Array<{ content: string }>)[1]!.content).toContain('<validation_feedback>');
  });

  it('treats a cut-off answer, a refusal and a content filter as such', async () => {
    // Cut off even with room for the whole answer: reported, not retried again.
    const cut = provider([ok('{"status":"rea', { finish: 'length' }), ok('{"status":"rea', { finish: 'length' })]);
    const e = await expectCode(cut.p.generate(request()), 'AI_BAD_OUTPUT');
    expect(e.message).toMatch(/cut off/);
    expect(cut.sent).toHaveLength(2);
    await expectCode(provider([ok('', { refusal: 'I can’t help with that.' })]).p.generate(request()), 'AI_REFUSED');
    await expectCode(provider([ok('', { finish: 'content_filter' })]).p.generate(request()), 'AI_REFUSED');
  });

  it('maps HTTP failures to the app’s own errors, named for the service, and retries the passing ones', async () => {
    const e401 = await expectCode(provider([fail(401, 'No auth credentials found')]).p.generate(request()), 'AI_NOT_AUTHENTICATED');
    expect(e401.message).toContain('OpenRouter');
    await expectCode(provider([fail(402, 'Insufficient credits')]).p.generate(request()), 'AI_USAGE_LIMIT');
    await expectCode(provider([fail(429, 'You exceeded your current quota', 'insufficient_quota')]).p.generate(request()), 'AI_USAGE_LIMIT');
    const e404 = await expectCode(provider([fail(404, 'model not found')]).p.generate(request()), 'AI_MODEL_UNAVAILABLE');
    expect(e404.message).toContain('test/model-a');
    await expectCode(provider([fail(400, "This model's maximum context length is 8192 tokens")]).p.generate(request()), 'AI_INPUT_TOO_LARGE');
    const flaky = provider([fail(503, 'busy'), ok({ status: 'ready', note: 'after a pause' })]);
    expect(((await flaky.p.generate(request())).data as { note: string }).note).toBe("after a pause");
    await expectCode(provider([fail(429, 'slow down'), fail(429, 'slow down')]).p.generate(request()), 'AI_RATE_LIMITED');
    const down = await expectCode(provider([fail(500, 'x'), fail(500, 'x')]).p.generate(request()), 'AI_OVERLOADED');
    expect(`${down.message} ${down.action}`).not.toMatch(/Claude|terminal/);
  });

  it('logs what a service refused with every credential removed, and tells people only to try again', async () => {
    const echoed = `Incorrect API key provided: ${KEY.slice(0, 8)}****${KEY.slice(-4)}. Also ${KEY}. Bearer ${KEY}`;
    const { p, warnings } = provider([fail(400, echoed), fail(400, echoed), fail(400, echoed), fail(400, echoed)]);
    const err = await expectCode(p.generate(request()), 'AI_FAILED');
    const log = warnings.join('\n');
    expect(log).toContain('Incorrect API key provided');
    expect(log).not.toContain(KEY);
    expect(log).not.toContain(KEY.slice(-4));
    expect(log).not.toContain(KEY.slice(0, 12));
    expect(`${err.message} ${err.action}`).not.toMatch(/terminal|`claude|Incorrect/);
    expect(JSON.stringify(err.toBody())).not.toContain('Incorrect');
  });

  it('reports an error a service sends part-way through its answer', async () => {
    const body = `data: ${JSON.stringify({ choices: [{ delta: { content: '{"sta' } }] })}\n\ndata: ${JSON.stringify({ error: { message: 'upstream provider failed' } })}\n\n`;
    const { p, warnings } = provider([{ status: 200, body, type: 'text/event-stream' }]);
    await expectCode(p.generate(request()), 'AI_FAILED');
    expect(warnings.join('\n')).toContain('upstream provider failed');
  });

  it('retries when a router\'s upstream times out part-way, and says the service is busy if it keeps happening', async () => {
    const timeout = (): Reply => ({
      status: 200,
      body: `data: ${JSON.stringify({ choices: [{ delta: { content: '{"sta' } }] })}\n\ndata: ${JSON.stringify({ error: { code: 504, message: 'The operation was aborted', metadata: { error_type: 'timeout' } } })}\n\n`,
      type: 'text/event-stream',
    });
    const recovered = provider([timeout(), ok({ status: 'ready', note: 'second time' })]);
    expect(((await recovered.p.generate(request())).data as { note: string }).note).toBe('second time');
    expect(recovered.sent).toHaveLength(2);

    const busy = provider([timeout(), timeout()]);
    await expectCode(busy.p.generate(request()), 'AI_OVERLOADED');
    expect(busy.sent).toHaveLength(2);

    const rateLimited = (): Reply => ({ status: 200, body: `data: ${JSON.stringify({ error: { code: 429, message: 'Rate limit exceeded: free-models-per-day' } })}\n\n`, type: 'text/event-stream' });
    const limited = provider([rateLimited(), rateLimited()]);
    await expectCode(limited.p.generate(request()), 'AI_RATE_LIMITED');
  });

  it('explains that a free model\'s limit is shared, rather than blaming the person\'s requests', async () => {
    const upstream = (): Reply => fail(429, 'Provider returned error');
    const free = provider([upstream(), upstream()], { models: { sonnet: 'vendor/model:free', opus: null, haiku: null } });
    const err = await expectCode(free.p.generate(request()), 'AI_RATE_LIMITED');
    expect(err.message).toContain('vendor/model:free');
    expect(err.action).toMatch(/share one limit/);
    const paid = provider([upstream(), upstream()]);
    expect((await expectCode(paid.p.generate(request()), 'AI_RATE_LIMITED')).action).not.toMatch(/free/i);
  });

  it('needs an address, a model and (away from this computer) a key before sending anything', async () => {
    const none = provider([], { key: null });
    const s = await none.p.status();
    expect(s.ready).toBe(false);
    expect(s.problems[0]!.code).toBe('AI_NOT_AUTHENTICATED');
    await expectCode(none.p.generate(request()), 'AI_NOT_AUTHENTICATED');
    expect(none.sent).toHaveLength(0);
    expect((await provider([], { models: { sonnet: null } }).p.status()).problems[0]!.code).toBe('AI_MODEL_UNAVAILABLE');
    expect((await provider([], { base: null }).p.status()).ready).toBe(false);
    // A model server on this computer needs no key, and costs nothing per request.
    const local = provider([ok({ status: 'ready', note: 'local' })], { key: null, base: 'http://127.0.0.1:11434/v1' });
    expect(await local.p.status()).toMatchObject({ ready: true, paidUsage: false, service: 'Ollama' });
    await local.p.generate(request());
    expect(local.sent[0]!.headers).not.toHaveProperty('authorization');
  });

  it('checks the key by listing models, and flags a configured model the service doesn’t list', async () => {
    const list = { status: 200, body: JSON.stringify({ data: [{ id: 'test/model-a' }, { id: 'other/model' }] }) };
    const { p, sent } = provider([list, list]);
    const s = await p.status({ refresh: true });
    expect(sent[0]).toMatchObject({ url: `${BASE}/models`, method: 'GET' });
    expect(s).toMatchObject({ ready: true, service: 'OpenRouter', models: { sonnet: 'test/model-a', opus: 'test/model-b', haiku: 'test/model-a' } });
    expect(s.problems[0]!.message).toContain('test/model-b');
    expect(await p.listModels()).toEqual(['other/model', 'test/model-a']);
    expect(JSON.stringify(s)).not.toContain(KEY);
    const bad = provider([fail(401, 'bad key')]);
    expect(await bad.p.status({ refresh: true })).toMatchObject({ ready: false, loggedIn: false });
  });

  it('gives the largest schema to the service without strict mode, so optional fields are allowed', async () => {
    const { p, sent } = provider([ok({})]);
    await p.generate(request({ schema: ProfileFactsSchema, task: 'profile.extract' })).catch(() => {});
    const format = sent[0]!.body!.response_format as { json_schema: { strict: boolean; schema: { type: string } } };
    expect(format.json_schema.strict).toBe(false);
    expect(format.json_schema.schema.type).toBe('object');
  });

  it('names well-known services from their address', () => {
    expect(serviceNameFor('https://api.openai.com/v1')).toBe('OpenAI');
    expect(serviceNameFor('https://openrouter.ai/api/v1')).toBe('OpenRouter');
    expect(serviceNameFor('https://generativelanguage.googleapis.com/v1beta/openai')).toBe('Gemini');
    expect(serviceNameFor('http://localhost:1234/v1')).toBe('LM Studio');
    expect(serviceNameFor('https://llm.internal.example.com/v1')).toBe('llm.internal.example.com');
  });
});
