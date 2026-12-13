import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/server/config.ts';
import { loadHostedSecrets } from '../../src/server/hosted/secrets.ts';
import type { FittingView, OperationView } from '../../src/web/lib/api.ts';
import { JOB_TEXT, RESUME_TEXT } from '../fixtures/build.ts';
import { API_KEY, BROWSER, makeHostedApp, SECRET, type Browser, type HostedTestApp } from '../helpers/hosted.ts';

let t: HostedTestApp | null = null;
afterEach(async () => {
  await t?.close();
  t = null;
});

async function settle(b: Browser, op: OperationView | null | undefined): Promise<OperationView> {
  if (!op) throw new Error('expected an operation');
  for (let i = 0; i < 200; i++) {
    const view = (await b.get(`/api/operations/${op.id}`)).json() as OperationView;
    if (view.status !== 'queued' && view.status !== 'running') return view;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('operation did not finish');
}

async function analyse(b: Browser): Promise<void> {
  const res = await b.send('POST', '/api/profile/resume-text', { text: RESUME_TEXT });
  expect(res.statusCode).toBe(200);
  expect((await settle(b, res.json().operation)).status).toBe('succeeded');
}

async function fitting(b: Browser): Promise<FittingView> {
  const res = await b.send('POST', '/api/fittings', { source: 'text', text: JOB_TEXT });
  expect(res.statusCode).toBe(200);
  const { fitting: f, operation } = res.json() as { fitting: FittingView; operation: OperationView };
  expect((await settle(b, operation)).status).toBe('succeeded');
  return f;
}

describe('hosted configuration', () => {
  const base = { PERFECT_SUIT_MODE: 'hosted', PERFECT_SUIT_PUBLIC_ORIGIN: 'https://suit.example.com' };

  it('is off unless asked for, and local mode stays on loopback', () => {
    expect(loadConfig({} as NodeJS.ProcessEnv).mode).toBe('local');
    expect(() => loadConfig({ PERFECT_SUIT_HOST: '0.0.0.0' } as NodeJS.ProcessEnv)).toThrow(/loopback/);
    expect(() => loadConfig({ PERFECT_SUIT_MODE: 'prod' } as NodeJS.ProcessEnv)).toThrow(/local or hosted/);
  });

  it('needs an https origin with no path', () => {
    expect(() => loadConfig({ PERFECT_SUIT_MODE: 'hosted' } as NodeJS.ProcessEnv)).toThrow(/PUBLIC_ORIGIN is required/);
    expect(() => loadConfig({ ...base, PERFECT_SUIT_PUBLIC_ORIGIN: 'http://suit.example.com' } as NodeJS.ProcessEnv)).toThrow(/https/);
    expect(() => loadConfig({ ...base, PERFECT_SUIT_PUBLIC_ORIGIN: 'https://suit.example.com/app' } as NodeJS.ProcessEnv)).toThrow(/no path/);
    const c = loadConfig({ ...base, PORT: '8080' } as NodeJS.ProcessEnv);
    expect(c).toMatchObject({ mode: 'hosted', host: '0.0.0.0', port: 8080, claudePath: null });
    expect(c.hosted).toMatchObject({ publicOrigin: 'https://suit.example.com', signup: 'invite', trustProxy: false });
    // Plain http only for trying it out on this computer.
    expect(loadConfig({ ...base, PERFECT_SUIT_PUBLIC_ORIGIN: 'http://localhost:7848' } as NodeJS.ProcessEnv).hosted!.publicOrigin).toBe('http://localhost:7848');
  });

  it('refuses to start without the API key and a strong server secret, and scrubs them from the environment', () => {
    expect(() => loadHostedSecrets({ PERFECT_SUIT_SECRET: SECRET } as NodeJS.ProcessEnv)).toThrow(/API key/);
    expect(() => loadHostedSecrets({ ANTHROPIC_API_KEY: API_KEY, PERFECT_SUIT_SECRET: 'short' } as NodeJS.ProcessEnv)).toThrow(/32/);
    const env = { ANTHROPIC_API_KEY: API_KEY, PERFECT_SUIT_SECRET: SECRET, ANTHROPIC_AUTH_TOKEN: 'x' } as NodeJS.ProcessEnv;
    const s = loadHostedSecrets(env, true);
    expect(s.apiKey()).toBe(API_KEY);
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.PERFECT_SUIT_SECRET).toBeUndefined();
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(JSON.stringify(s)).not.toContain(API_KEY);
  });
});

describe('hosted configuration of the AI service', () => {
  const base = { PERFECT_SUIT_MODE: 'hosted', PERFECT_SUIT_PUBLIC_ORIGIN: 'https://suit.example.com' };
  const other = { ...base, PERFECT_SUIT_AI_PROVIDER: 'openai-compatible', PERFECT_SUIT_AI_BASE_URL: 'https://openrouter.ai/api/v1', PERFECT_SUIT_AI_MODEL: 'vendor/model-1' };

  it('uses the Claude API unless another service is named, and never Claude Code', () => {
    expect(loadConfig(base as NodeJS.ProcessEnv).hosted!.ai).toMatchObject({ provider: 'anthropic-api', baseUrl: null, models: { sonnet: null } });
    expect(() => loadConfig({ ...base, PERFECT_SUIT_AI_PROVIDER: 'claude-code' } as NodeJS.ProcessEnv)).toThrow(/Claude Code can't serve/);
  });

  it('needs an https address and a model for an OpenAI-compatible service', () => {
    expect(loadConfig(other as NodeJS.ProcessEnv).hosted!.ai).toMatchObject({
      provider: 'openai-compatible',
      baseUrl: 'https://openrouter.ai/api/v1',
      models: { sonnet: 'vendor/model-1', opus: null, haiku: null },
      reasoningEffort: false,
      keyless: false,
    });
    expect(() => loadConfig({ ...other, PERFECT_SUIT_AI_BASE_URL: '' } as NodeJS.ProcessEnv)).toThrow(/BASE_URL is required/);
    expect(() => loadConfig({ ...other, PERFECT_SUIT_AI_MODEL: '' } as NodeJS.ProcessEnv)).toThrow(/MODEL is required/);
    expect(() => loadConfig({ ...other, PERFECT_SUIT_AI_MODEL: 'two words' } as NodeJS.ProcessEnv)).toThrow(/not a model name/);
    expect(() => loadConfig({ ...other, PERFECT_SUIT_AI_BASE_URL: 'http://ollama:11434/v1' } as NodeJS.ProcessEnv)).toThrow(/https/);
    expect(loadConfig({ ...other, PERFECT_SUIT_AI_BASE_URL: 'http://ollama:11434/v1', PERFECT_SUIT_AI_ALLOW_HTTP: '1' } as NodeJS.ProcessEnv).hosted!.ai.baseUrl).toBe('http://ollama:11434/v1');
  });

  it('needs that service’s key (unless it needs none) and scrubs every key variable from the environment', () => {
    const ai = { provider: 'openai-compatible' as const };
    expect(() => loadHostedSecrets({ PERFECT_SUIT_SECRET: SECRET, ANTHROPIC_API_KEY: API_KEY } as NodeJS.ProcessEnv, false, ai)).toThrow(/AI service’s key/);
    expect(loadHostedSecrets({ PERFECT_SUIT_SECRET: SECRET } as NodeJS.ProcessEnv, false, { ...ai, keyless: true }).apiKey()).toBeNull();
    const env = { PERFECT_SUIT_AI_API_KEY: 'sk-or-v1-secret', OPENAI_API_KEY: 'sk-x', OPENROUTER_API_KEY: 'sk-y', ANTHROPIC_API_KEY: API_KEY, PERFECT_SUIT_SECRET: SECRET } as NodeJS.ProcessEnv;
    const s = loadHostedSecrets(env, true, ai);
    expect(s.apiKey()).toBe('sk-or-v1-secret');
    for (const name of ['PERFECT_SUIT_AI_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'PERFECT_SUIT_SECRET']) expect(env[name], name).toBeUndefined();
  });
});

describe('hosted server', () => {
  it('requires a session for every API route except health and sign-in', async () => {
    t = await makeHostedApp();
    const anon = t.browser();
    // The payment service's webhook is checked by its signature instead (see plans.test.ts).
    const open = new Set(['/api/health', '/api/auth/session', '/api/auth/login', '/api/auth/signup', '/api/billing/webhook']);
    const guarded = t.routes.filter((r) => r.url.startsWith('/api/') && !open.has(r.url) && r.method !== 'HEAD');
    expect(guarded.length).toBeGreaterThan(30);
    for (const r of guarded) {
      const url = r.url.replace(/:id/g, '00000000-0000-4000-8000-000000000000').replace(/:kind/g, 'resume');
      const res = r.method === 'GET' ? await anon.get(url) : await anon.send(r.method as 'POST', url, {});
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(401);
    }
    expect((await anon.get('/api/health')).statusCode).toBe(200);
    expect((await anon.get('/api/auth/session')).json()).toMatchObject({ mode: 'hosted', account: null });
  });

  it('has no local-only routes: folders, Downloads, profiles, diagnostics or the AI connection', async () => {
    t = await makeHostedApp();
    const b = await t.signedIn('ana@example.com');
    const urls = t.routes.map((r) => r.url);
    for (const prefix of ['/api/suit-folder', '/api/downloads', '/api/workspaces', '/api/system/diagnostics', '/api/system/ai']) {
      expect(urls.filter((u) => u.startsWith(prefix)), prefix).toEqual([]);
    }
    expect(urls.some((u) => u.endsWith('/folder') || u.endsWith('/folder/reveal'))).toBe(false);
    expect((await b.get('/api/suit-folder')).statusCode).toBe(404);
    expect((await b.send('PUT', '/api/suit-folder', { path: '/etc' })).statusCode).toBe(404);
    expect((await b.get('/api/workspaces')).statusCode).toBe(404);
    expect((await b.get('/api/system/diagnostics')).statusCode).toBe(404);
    expect((await b.send('PUT', '/api/system/ai/connection', { provider: 'claude-code' })).statusCode).toBe(404);
    // Per-token billing is the operator's, never a setting for the person.
    expect((await b.send('PATCH', '/api/settings', { allowPaidUsage: true })).statusCode).toBe(400);
    expect((await b.send('PATCH', '/api/settings', { model: 'opus' })).statusCode).toBe(200);
  });

  it('answers only its own host and origin, needs the app header, and sends HSTS', async () => {
    t = await makeHostedApp();
    const b = await t.signedIn('ana@example.com');
    const cookie = b.cookie!;
    const wrongHost = await t.app.inject({ method: 'GET', url: '/api/system/status', headers: { ...BROWSER, host: 'evil.example', cookie } });
    expect(wrongHost.statusCode).toBe(421);
    // Health checks from a container or load balancer use whatever name they like.
    expect((await t.app.inject({ method: 'GET', url: '/api/health', headers: { host: '10.0.0.5:7848' } })).statusCode).toBe(200);
    const wrongOrigin = await t.app.inject({ method: 'POST', url: '/api/privacy/acknowledge', headers: { ...BROWSER, origin: 'https://evil.example', cookie } });
    expect(wrongOrigin.statusCode).toBe(403);
    const noHeader = await t.app.inject({ method: 'POST', url: '/api/privacy/acknowledge', headers: { host: BROWSER.host, origin: BROWSER.origin, cookie } });
    expect(noHeader.statusCode).toBe(403);
    const crossSite = await t.app.inject({ method: 'GET', url: '/api/applications', headers: { ...BROWSER, 'sec-fetch-site': 'cross-site', cookie } });
    expect(crossSite.statusCode).toBe(403);
    const ok = await b.get('/api/system/status');
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['strict-transport-security']).toMatch(/max-age=\d+/);
    expect(ok.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });

  it('signs in with a hardened cookie, and treats unknown emails like wrong passwords', async () => {
    t = await makeHostedApp();
    const b = t.browser();
    const weak = await b.send('POST', '/api/auth/signup', { email: 'ana@example.com', password: 'short' });
    expect(weak.statusCode).toBe(400);
    const up = await b.send('POST', '/api/auth/signup', { email: 'Ana@Example.com', password: 'correct horse battery staple' });
    expect(up.statusCode).toBe(200);
    const cookie = String(up.headers['set-cookie']);
    expect(cookie).toMatch(/^__Host-ps_session=[A-Za-z0-9_-]{43};/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Path=/');
    expect((await b.get('/api/auth/session')).json().account.email).toBe('ana@example.com');
    // The token is stored only as a keyed hash.
    const token = cookie.split(';')[0]!.split('=')[1]!;
    expect(existsSync(join(t.dataDir, 'auth.db'))).toBe(true);
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(join(t.dataDir, 'auth.db')).includes(token)).toBe(false);

    const again = t.browser();
    expect((await again.send('POST', '/api/auth/signup', { email: 'ana@example.com', password: 'another long password' })).statusCode).toBe(409);
    const wrong = await again.send('POST', '/api/auth/login', { email: 'ana@example.com', password: 'not the password!!' });
    const unknown = await again.send('POST', '/api/auth/login', { email: 'nobody@example.com', password: 'not the password!!' });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json().error).toEqual(unknown.json().error);
    expect((await again.send('POST', '/api/auth/login', { email: 'ANA@example.com', password: 'correct horse battery staple' })).statusCode).toBe(200);

    expect((await b.send('POST', '/api/auth/logout')).statusCode).toBe(200);
    expect(b.cookie).toBeNull();
    expect((await t.app.inject({ method: 'GET', url: '/api/applications', headers: { ...BROWSER, cookie: `__Host-ps_session=${token}` } })).statusCode).toBe(401);
  });

  it('limits repeated sign-in attempts', async () => {
    t = await makeHostedApp();
    await t.signedIn('ana@example.com');
    const b = t.browser();
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await b.send('POST', '/api/auth/login', { email: 'ana@example.com', password: 'wrong password here' })).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
  });

  it('honours the sign-up mode: invite codes work once, closed means closed', async () => {
    t = await makeHostedApp({ PERFECT_SUIT_SIGNUP: 'invite' });
    const b = t.browser();
    expect((await b.get('/api/auth/session')).json().signup).toBe('invite');
    expect((await b.send('POST', '/api/auth/signup', { email: 'ana@example.com', password: 'correct horse battery staple' })).statusCode).toBe(403);
    const { code } = t.runtime.accounts.createInvite({ days: 7 });
    expect((await b.send('POST', '/api/auth/signup', { email: 'ana@example.com', password: 'correct horse battery staple', invite: code })).statusCode).toBe(200);
    const c = t.browser();
    expect((await c.send('POST', '/api/auth/signup', { email: 'ben@example.com', password: 'correct horse battery staple', invite: code })).statusCode).toBe(403);
    await t.close();

    t = await makeHostedApp({ PERFECT_SUIT_SIGNUP: 'closed' });
    expect((await t.browser().send('POST', '/api/auth/signup', { email: 'ana@example.com', password: 'correct horse battery staple' })).statusCode).toBe(403);
  });

  it('keeps each person’s data apart: own folder, own database, no access by id', async () => {
    t = await makeHostedApp();
    const ana = await t.signedIn('ana@example.com');
    const ben = await t.signedIn('ben@example.com');
    await analyse(ana);
    const f = await fitting(ana);

    expect(((await ana.get('/api/fittings')).json() as unknown[]).length).toBe(1);
    expect((await ben.get('/api/fittings')).json()).toEqual([]);
    expect((await ben.get(`/api/fittings/${f.id}`)).statusCode).toBe(404);
    expect((await ben.send('DELETE', `/api/fittings/${f.id}`)).statusCode).toBe(404);
    expect((await ben.get('/api/profile')).json().profile).toBeNull();
    expect((await ana.get(`/api/fittings/${f.id}`)).statusCode).toBe(200);

    const users = readdirSync(join(t.dataDir, 'users'));
    expect(users).toHaveLength(2);
    for (const id of users) expect(existsSync(join(t.dataDir, 'users', id, 'perfect-suit.db'))).toBe(true);
  });

  it('shows nothing about the server in the status, and never sends the API key anywhere', async () => {
    t = await makeHostedApp();
    const b = await t.signedIn('ana@example.com');
    await analyse(b);
    const status = (await b.get('/api/system/status')).json();
    expect(status.mode).toBe('hosted');
    expect(status.storage).toBeNull();
    expect(status.platform).toBe('web');
    expect(status.ai).toMatchObject({ provider: 'hosted', binary: null, authMethod: null, version: null, service: 'Claude' });
    expect(status.account).toMatchObject({ email: 'ana@example.com', dailyAiCalls: 60 });
    const all = t.bodies.join('\n');
    expect(all).not.toContain(t.dataDir);
    expect(all).not.toContain(API_KEY);
    expect(all).not.toContain(SECRET);
  });

  it('stops AI work at the daily allowance', async () => {
    t = await makeHostedApp({ PERFECT_SUIT_DAILY_AI_CALLS: '2' });
    const b = await t.signedIn('ana@example.com');
    await analyse(b); // two requests: facts and insights
    expect((await b.get('/api/system/status')).json().account.aiCallsToday).toBe(2);
    const res = await b.send('POST', '/api/fittings', { source: 'text', text: JOB_TEXT });
    const done = await settle(b, res.json().operation);
    expect(done.status).toBe('failed');
    expect(done.error?.code).toBe('AI_USAGE_LIMIT');
    expect(done.error?.message).toContain('allowance');
  });

  it('hides problems with the operator’s API account from people', async () => {
    t = await makeHostedApp();
    t.ai.fail('profile.extract', 'AI_NOT_AUTHENTICATED');
    const b = await t.signedIn('ana@example.com');
    const res = await b.send('POST', '/api/profile/resume-text', { text: RESUME_TEXT });
    const done = await settle(b, res.json().operation);
    expect(done.status).toBe('failed');
    expect(done.error?.code).toBe('AI_FAILED');
    expect(done.error?.message).toBe('The AI service is unavailable right now.');
  });

  it('never gives people advice about Claude Code, terminals or claude.ai', async () => {
    const codes = ['AI_FAILED', 'AI_NOT_INSTALLED', 'AI_NOT_AUTHENTICATED', 'AI_USAGE_LIMIT', 'AI_PAID_AUTH_BLOCKED', 'AI_MODEL_UNAVAILABLE', 'AI_TIMEOUT', 'AI_BAD_OUTPUT', 'AI_RATE_LIMITED', 'AI_OVERLOADED'] as const;
    for (const code of codes) {
      t = await makeHostedApp();
      t.ai.fail('profile.extract', code);
      const b = await t.signedIn('ana@example.com');
      const res = await b.send('POST', '/api/profile/resume-text', { text: RESUME_TEXT });
      const done = await settle(b, res.json().operation);
      expect(done.status, code).toBe('failed');
      const text = `${done.error?.message} ${done.error?.action}`;
      expect(text, code).not.toMatch(/terminal|`claude|claude\.ai|claude code|\/login|subscription|plan’s|Settings → Claude/i);
      await t.close();
      t = null;
    }
  });

  it('keeps a person’s context open while their request is answered, whatever public routes they call', async () => {
    t = await makeHostedApp();
    const b = await t.signedIn('ana@example.com');
    const id = (await b.get('/api/auth/session')).json().account.id as string;
    await b.get('/api/profile');
    expect(t.runtime.inflight(id)).toBe(0);
    // A request still being answered…
    t.runtime.acquire(id);
    // …isn't forgotten because public routes were called with the same cookie meanwhile.
    for (let i = 0; i < 3; i++) await b.get('/api/auth/session');
    await b.send('POST', '/api/auth/logout');
    expect(t.runtime.inflight(id)).toBe(1);
    t.runtime.release(id);
  });

  it('signs every other device out when the password changes', async () => {
    t = await makeHostedApp();
    const one = await t.signedIn('ana@example.com');
    const two = t.browser();
    await two.send('POST', '/api/auth/login', { email: 'ana@example.com', password: 'correct horse battery staple' });
    expect((await two.get('/api/applications')).statusCode).toBe(200);
    expect((await one.send('POST', '/api/auth/password', { current: 'wrong one entirely', next: 'a brand new long password' })).statusCode).toBe(400);
    expect((await one.send('POST', '/api/auth/password', { current: 'correct horse battery staple', next: 'a brand new long password' })).statusCode).toBe(200);
    expect((await one.get('/api/applications')).statusCode).toBe(200);
    expect((await two.get('/api/applications')).statusCode).toBe(401);
  });

  it('deletes an account with everything in it', async () => {
    t = await makeHostedApp();
    const b = await t.signedIn('ana@example.com');
    await analyse(b);
    const id = (await b.get('/api/auth/session')).json().account.id as string;
    const dir = join(t.dataDir, 'users', id);
    expect(existsSync(dir)).toBe(true);
    expect((await b.send('DELETE', '/api/auth/account', { password: 'wrong password here', confirm: 'DELETE MY ACCOUNT' })).statusCode).toBe(400);
    expect((await b.send('DELETE', '/api/auth/account', { password: 'correct horse battery staple', confirm: 'DELETE MY ACCOUNT' })).statusCode).toBe(200);
    expect(existsSync(dir)).toBe(false);
    expect(t.runtime.isOpen(id)).toBe(false);
    expect((await b.get('/api/applications')).statusCode).toBe(401);
    expect((await t.browser().send('POST', '/api/auth/login', { email: 'ana@example.com', password: 'correct horse battery staple' })).statusCode).toBe(401);
  });

  it('closes idle people’s databases and reopens them on the next request', async () => {
    t = await makeHostedApp();
    const b = await t.signedIn('ana@example.com');
    await analyse(b);
    const id = (await b.get('/api/auth/session')).json().account.id as string;
    expect(t.runtime.isOpen(id)).toBe(true);
    // Pretend ten minutes have passed.
    const realNow = Date.now;
    Date.now = () => realNow() + 11 * 60_000;
    try {
      await t.runtime.sweep();
    } finally {
      Date.now = realNow;
    }
    expect(t.runtime.isOpen(id)).toBe(false);
    expect((await b.get('/api/profile')).json().profile).not.toBeNull();
  });
});

describe('hosted server on an OpenAI-compatible service', () => {
  const OTHER_KEY = 'sk-or-v1-OPERATOR-KEY-NEVER-TO-BE-SEEN-0000';

  async function serverWith(reply: (body: Record<string, unknown>) => { status: number; body: string; type?: string }) {
    const { OpenAiCompatibleProvider } = await import('../../src/server/ai/openai-compatible.ts');
    const sent: Array<Record<string, unknown>> = [];
    const provider = new OpenAiCompatibleProvider({
      apiKey: () => OTHER_KEY,
      baseUrl: () => 'https://openrouter.ai/api/v1',
      models: () => ({ sonnet: 'vendor/model-1' }),
      maxConcurrent: 2,
      maxRetries: 0,
      fetch: (async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sent.push(body);
        const r = reply(body);
        return new Response(r.body, { status: r.status, headers: { 'content-type': r.type ?? 'application/json' } });
      }) as typeof fetch,
    });
    t = await makeHostedApp({}, { provider });
    return { t, sent };
  }

  it('names the service to people, hides the operator’s key, and turns a rejected key into “unavailable”', async () => {
    const { t: app } = await serverWith(() => ({ status: 401, body: JSON.stringify({ error: { message: `Invalid key ${OTHER_KEY}` } }) }));
    const b = await app.signedIn('ana@example.com');
    const status = (await b.get('/api/system/status')).json();
    expect(status.ai).toMatchObject({ service: 'OpenRouter', models: { sonnet: 'vendor/model-1' } });
    const res = await b.send('POST', '/api/profile/resume-text', { text: RESUME_TEXT });
    const done = await settle(b, res.json().operation);
    expect(done.error).toMatchObject({ code: 'AI_FAILED', message: 'The AI service is unavailable right now.' });
    for (const body of app.bodies) expect(body).not.toContain(OTHER_KEY);
  });

  it('asks people to accept the privacy notice again when the server moves to another AI service', async () => {
    const ai = new (await import('../helpers/scripted-ai.ts')).ScriptedAi();
    t = await makeHostedApp({}, { ai });
    const b = await t.signedIn('ana@example.com');
    expect((await b.get('/api/system/status')).json().privacy.acknowledged).toBe(true);
    ai.service = 'openai-compatible:api.openai.com';
    expect((await b.get('/api/system/status')).json().privacy.acknowledged).toBe(false);
    expect((await b.send('POST', '/api/profile/resume-text', { text: RESUME_TEXT })).statusCode).toBe(412);
    await b.send('POST', '/api/privacy/acknowledge');
    expect((await b.get('/api/system/status')).json().privacy.acknowledged).toBe(true);
  });
});
