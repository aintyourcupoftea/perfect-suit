import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../src/server/config.ts';
import { buildHostedApp } from '../../src/server/http/app.ts';
import { HostedRuntime } from '../../src/server/hosted/runtime.ts';
import { loadHostedSecrets } from '../../src/server/hosted/secrets.ts';
import type { ProviderId } from '../../src/server/hosted/oauth.ts';
import type { AiProvider } from '../../src/server/ai/types.ts';
import { planById, type PlanId } from '../../src/shared/plans.ts';
import { ScriptedAi } from './scripted-ai.ts';

export const PUBLIC = 'https://suit.example.test';
export const BROWSER = { host: 'suit.example.test', origin: PUBLIC, 'x-perfect-suit': '1', 'sec-fetch-site': 'same-origin' };
export const API_KEY = 'sk-ant-api03-THIS-KEY-MUST-NEVER-REACH-A-BROWSER';
export const SECRET = 'a-test-server-secret-that-is-long-enough-1234567890';

export interface Browser {
  cookie: string | null;
  get(url: string): Promise<LightMyRequestResponse>;
  send(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown): Promise<LightMyRequestResponse>;
}

export interface HostedTestApp {
  app: FastifyInstance;
  runtime: HostedRuntime;
  ai: ScriptedAi;
  dataDir: string;
  routes: Array<{ method: string; url: string }>;
  /** Every response body the server sent, to check none carries a secret. */
  bodies: string[];
  browser(): Browser;
  /**
   * A new browser that signs up (open sign-up) and has accepted the privacy
   * notice. It has a one-month pass, added the way the admin command adds
   * one, unless `pass` says otherwise (false: none).
   */
  signedIn(email: string, password?: string, opts?: { pass?: PlanId | false }): Promise<Browser>;
  /** The signed-in account's id. */
  idOf(b: Browser): Promise<string>;
  close(): Promise<void>;
}

export interface HostedTestOptions {
  ai?: ScriptedAi;
  provider?: AiProvider;
  /** More secret variables, such as Dodo Payments' keys. */
  secrets?: Record<string, string>;
  /** Answers Dodo Payments' API. */
  paymentsFetch?: typeof fetch;
  /** Answers the sign-in providers (Google, GitHub, LinkedIn). */
  oauthFetch?: typeof fetch;
}

export async function makeHostedApp(env: Record<string, string> = {}, opts: HostedTestOptions = {}): Promise<HostedTestApp> {
  const dataDir = mkdtempSync(join(tmpdir(), 'perfect-suit-hosted-'));
  const config = loadConfig({
    PERFECT_SUIT_MODE: 'hosted',
    PERFECT_SUIT_PUBLIC_ORIGIN: PUBLIC,
    PERFECT_SUIT_DATA_DIR: dataDir,
    PERFECT_SUIT_SIGNUP: 'open',
    PERFECT_SUIT_LOG_LEVEL: 'silent',
    ...env,
  } as NodeJS.ProcessEnv);
  const secrets = loadHostedSecrets({ ANTHROPIC_API_KEY: API_KEY, PERFECT_SUIT_SECRET: SECRET, ...opts.secrets } as NodeJS.ProcessEnv, false, config.hosted!.ai, {
    payments: config.hosted!.plans.dodo !== null,
    signInWith: Object.keys(config.hosted!.signInWith) as ProviderId[],
  });
  const ai = opts.ai ?? new ScriptedAi();
  const quiet = { ...console, error: () => {}, warn: () => {}, log: () => {}, info: () => {} } as Console;
  const runtime = new HostedRuntime(config, secrets, { ai: opts.provider ?? ai, log: quiet, paymentsFetch: opts.paymentsFetch, oauthFetch: opts.oauthFetch });
  const routes: Array<{ method: string; url: string }> = [];
  const app = await buildHostedApp(runtime, { logger: false, collectRoutes: routes });
  const bodies: string[] = [];
  app.addHook('onSend', async (_req, _reply, payload) => {
    if (typeof payload === 'string') bodies.push(payload);
    return payload;
  });

  const browser = (): Browser => {
    const b: Browser = {
      cookie: null,
      async get(url) {
        const res = await app.inject({ method: 'GET', url, headers: { ...BROWSER, ...(b.cookie ? { cookie: b.cookie } : {}) } });
        keep(res);
        return res;
      },
      async send(method, url, body) {
        const res = await app.inject({
          method,
          url,
          headers: { ...BROWSER, ...(b.cookie ? { cookie: b.cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
          payload: body === undefined ? undefined : JSON.stringify(body),
        });
        keep(res);
        return res;
      },
    };
    const keep = (res: LightMyRequestResponse): void => {
      const set = res.headers['set-cookie'];
      const line = Array.isArray(set) ? set[0] : set;
      if (!line) return;
      const pair = line.split(';')[0]!;
      b.cookie = pair.endsWith('=') ? null : pair;
    };
    return b;
  };

  return {
    app,
    runtime,
    ai,
    dataDir,
    routes,
    bodies,
    browser,
    async signedIn(email, password = 'correct horse battery staple', o = {}) {
      const b = browser();
      const res = await b.send('POST', '/api/auth/signup', { email, password });
      if (res.statusCode !== 200) throw new Error(`signup failed: ${res.body}`);
      const plan = o.pass === undefined ? '1m' : o.pass;
      if (plan) runtime.accounts.grantPass(res.json().account.id, { plan, days: planById(plan)!.days, source: 'admin' });
      await b.send('POST', '/api/privacy/acknowledge');
      return b;
    },
    async idOf(b) {
      return (await b.get('/api/auth/session')).json().account.id as string;
    },
    async close() {
      await app.close();
      await runtime.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
