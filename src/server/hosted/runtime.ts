import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { AnthropicApiProvider } from '../ai/anthropic-api.ts';
import { OpenAiCompatibleProvider } from '../ai/openai-compatible.ts';
import type { AiProvider } from '../ai/types.ts';
import { DEFAULT_MAX_PARALLEL, type AppConfig, type HostedConfig } from '../config.ts';
import { createContext, type AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { createSafeFetcher, type SafeFetcher } from '../jobs/retrieval/safe-fetch.ts';
import { cleanTmp, resolveDataPaths } from '../storage/paths.ts';
import { AccountStore } from './accounts.ts';
import { Billing, PASS_GRACE_MS } from './billing.ts';
import { DodoPayments, type PaymentProvider } from './dodo.ts';
import { OAuthClient, PROVIDER_NAMES, type OAuthClientOptions, type ProviderId } from './oauth.ts';
import { RateLimiter } from './rate-limit.ts';
import type { HostedSecrets } from './secrets.ts';
import { TenantAi } from './tenant-ai.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A person's context is closed after this long without requests or running work. */
const IDLE_MS = 10 * 60_000;
/** At most this many people's databases are open at once; the least recently used idle ones close first. */
const MAX_OPEN = 200;

interface OpenTenant {
  ctx: AppContext;
  ai: TenantAi;
  lastUsed: number;
  /** Requests being answered right now. */
  inflight: number;
}

export interface HostedRuntimeOptions {
  /** Tests supply a scripted provider instead of the Claude API. */
  ai?: AiProvider;
  fetcher?: SafeFetcher;
  log?: Console;
  /** Tests answer Dodo Payments' API themselves. */
  paymentsFetch?: typeof fetch;
  /** Tests answer the sign-in providers themselves. */
  oauthFetch?: typeof fetch;
}

/**
 * Everything the hosted server shares: the accounts database, one AI
 * service connection on the operator's key (the Claude API or any
 * OpenAI-compatible service), passes and the payment service, one fetcher
 * for job links, and an open context per active person. Each person's data lives in its own folder and
 * database (users/<id>/), exactly like a profile of the local app, so no
 * query can reach another person's records.
 */
export class HostedRuntime {
  readonly config: AppConfig & { mode: 'hosted'; hosted: HostedConfig };
  readonly accounts: AccountStore;
  readonly limiter = new RateLimiter();
  readonly ai: AiProvider;
  readonly billing: Billing;
  /** Sign in with Google, GitHub or LinkedIn, for each provider the operator set up. */
  readonly oauth: OAuthClient;
  private readonly fetcher: SafeFetcher;
  private readonly log: Console;
  private readonly tenants = new Map<string, OpenTenant>();
  private readonly sweeper: NodeJS.Timeout;
  private closing = false;

  constructor(config: AppConfig, secrets: HostedSecrets, opts: HostedRuntimeOptions = {}) {
    if (config.mode !== 'hosted' || !config.hosted) throw new Error('HostedRuntime needs a hosted configuration.');
    this.config = config as HostedRuntime['config'];
    this.log = opts.log ?? console;
    mkdirSync(join(config.dataDir, 'users'), { recursive: true, mode: 0o700 });
    cleanTmp(resolveDataPaths(config.dataDir));
    this.accounts = new AccountStore(join(config.dataDir, 'auth.db'), secrets.serverSecret(), { sessionDays: config.hosted.sessionDays });
    const clients: OAuthClientOptions['clients'] = {};
    for (const [id, c] of Object.entries(config.hosted.signInWith) as Array<[ProviderId, { clientId: string }]>) {
      const secret = secrets.oauthSecret(id);
      if (!secret) throw new Error(`${PROVIDER_NAMES[id]} sign-in has a client id but no client secret.`);
      clients[id] = { clientId: c.clientId, clientSecret: () => secret };
    }
    this.oauth = new OAuthClient({ publicOrigin: config.hosted.publicOrigin, serverSecret: secrets.serverSecret(), clients, fetch: opts.oauthFetch });
    const ai = config.hosted.ai;
    const maxConcurrent = config.maxParallel ?? DEFAULT_MAX_PARALLEL;
    this.ai =
      opts.ai ??
      (ai.provider === 'openai-compatible'
        ? new OpenAiCompatibleProvider({
            apiKey: () => secrets.apiKey(),
            baseUrl: () => ai.baseUrl,
            models: () => ai.models,
            serviceName: () => ai.serviceName,
            reasoningEffort: () => ai.reasoningEffort,
            maxConcurrent,
            log: this.log,
          })
        : new AnthropicApiProvider({
            apiKey: () => secrets.apiKey(),
            baseUrl: () => ai.baseUrl,
            models: () => ai.models,
            maxConcurrent,
            label: 'Claude',
            log: this.log,
          }));
    const plans = config.hosted.plans;
    const keys = secrets.payments();
    const payments: PaymentProvider | null =
      plans.dodo && keys ? new DodoPayments({ mode: plans.dodo.mode, apiKey: () => keys.apiKey, webhookKey: keys.webhookKey, fetch: opts.paymentsFetch, log: this.log }) : null;
    this.billing = new Billing({ accounts: this.accounts, plans, provider: payments, publicOrigin: config.hosted.publicOrigin, dailyAiCalls: config.hosted.dailyAiCalls, log: this.log });
    this.fetcher = opts.fetcher ?? createSafeFetcher();
    this.sweeper = setInterval(() => void this.sweep(), 60_000);
    this.sweeper.unref();
  }

  get hosted(): HostedConfig {
    return this.config.hosted;
  }

  private dirOf(userId: string): string {
    if (!UUID.test(userId)) throw new AppError('NOT_FOUND', 'Account not found.', { status: 404 });
    return join(this.config.dataDir, 'users', userId);
  }

  /** The person's context, opened on first use. Pair with `release` when the request ends. */
  acquire(userId: string): AppContext {
    if (this.closing) throw new AppError('SHUTTING_DOWN', 'The server is restarting.', { status: 503, action: 'Try again in a moment.' });
    let t = this.tenants.get(userId);
    if (!t) {
      const ai = new TenantAi({
        inner: this.ai,
        accounts: this.accounts,
        userId,
        dailyLimit: this.hosted.dailyAiCalls,
        parallel: this.hosted.perUserParallel,
        // Requests are refused at the door without a pass; this catches anything that gets past, and lets running work finish.
        gate: () => this.billing.requirePass(userId, PASS_GRACE_MS),
        log: this.log,
      });
      const ctx = createContext(
        { ...this.config, dataDir: this.dirOf(userId), maxParallel: this.hosted.perUserParallel },
        { log: this.log, shared: { ai, fetcher: this.fetcher, runtimeRoot: this.config.dataDir } },
      );
      ai.attach(ctx.db);
      t = { ctx, ai, lastUsed: Date.now(), inflight: 0 };
      this.tenants.set(userId, t);
      if (this.tenants.size > MAX_OPEN) void this.sweep();
    }
    t.lastUsed = Date.now();
    t.inflight++;
    return t.ctx;
  }

  release(userId: string): void {
    const t = this.tenants.get(userId);
    if (!t) return;
    t.inflight = Math.max(0, t.inflight - 1);
    t.lastUsed = Date.now();
  }

  /** Close the contexts nobody is using: idle ones, and the oldest when too many are open. */
  async sweep(): Promise<void> {
    const now = Date.now();
    const idle = [...this.tenants.entries()]
      .filter(([, t]) => t.inflight === 0 && t.ctx.operations.listActive().length === 0)
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    let excess = this.tenants.size - MAX_OPEN;
    for (const [id, t] of idle) {
      if (now - t.lastUsed < IDLE_MS && excess <= 0) continue;
      this.tenants.delete(id);
      excess--;
      await t.ctx.close().catch((err: unknown) => this.log.warn(`closing an idle account failed: ${(err as Error).message}`));
    }
  }

  /** Remove a person completely: stop their work, close their database, delete their folder and account. */
  async deleteAccount(userId: string): Promise<void> {
    const dir = this.dirOf(userId);
    const t = this.tenants.get(userId);
    if (t) {
      for (const op of t.ctx.operations.listActive()) t.ctx.operations.cancel(op.id);
      this.tenants.delete(userId);
      await t.ctx.close();
    }
    this.accounts.delete(userId);
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }

  /** For tests: how many of this person's requests are being answered. */
  inflight(userId: string): number {
    return this.tenants.get(userId)?.inflight ?? 0;
  }

  /** For tests and admin: is this person's context open right now? */
  isOpen(userId: string): boolean {
    return this.tenants.has(userId);
  }

  async close(): Promise<void> {
    this.closing = true;
    clearInterval(this.sweeper);
    for (const t of this.tenants.values()) t.ctx.operations.shutdown();
    await this.ai.shutdown();
    await this.fetcher.close();
    for (const t of this.tenants.values()) await t.ctx.close().catch(() => {});
    this.tenants.clear();
    this.limiter.close();
    this.accounts.close();
  }
}
