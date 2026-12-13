import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/server/config.ts';
import { PASS_GRACE_MS } from '../../src/server/hosted/billing.ts';
import { loadHostedSecrets, webhookKey } from '../../src/server/hosted/secrets.ts';
import type { OperationView } from '../../src/web/lib/api.ts';
import { JOB_TEXT, RESUME_TEXT } from '../fixtures/build.ts';
import { BROWSER, makeHostedApp, SECRET, type Browser, type HostedTestApp } from '../helpers/hosted.ts';

let t: HostedTestApp | null = null;
afterEach(async () => {
  await t?.close();
  t = null;
});

const DAY = 24 * 3600_000;
const DODO_KEY = 'dodo_test_THIS-KEY-MUST-NEVER-REACH-A-BROWSER';
const HOOK_SECRET = `whsec_${Buffer.from('a webhook signing key, only for these tests').toString('base64')}`;
const PRODUCTS = { PERFECT_SUIT_DODO_PRODUCT_14D: 'pdt_fourteen', PERFECT_SUIT_DODO_PRODUCT_1M: 'pdt_month', PERFECT_SUIT_DODO_PRODUCT_3M: 'pdt_quarter' };
const DODO_ENV = { PERFECT_SUIT_DODO_MODE: 'test', ...PRODUCTS };
const DODO_SECRETS = { PERFECT_SUIT_DODO_API_KEY: DODO_KEY, PERFECT_SUIT_DODO_WEBHOOK_SECRET: HOOK_SECRET };

async function settle(b: Browser, op: OperationView | null | undefined): Promise<OperationView> {
  if (!op) throw new Error('expected an operation');
  for (let i = 0; i < 200; i++) {
    const view = (await b.get(`/api/operations/${op.id}`)).json() as OperationView;
    if (view.status !== 'queued' && view.status !== 'running') return view;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('operation did not finish');
}

/** Run `fn` as if the clock were `ms` ahead. */
async function later<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  const realNow = Date.now;
  Date.now = () => realNow() + ms;
  try {
    return await fn();
  } finally {
    Date.now = realNow;
  }
}

/** Dodo Payments' API as far as the app uses it: checkout sessions and payments. */
class FakeDodo {
  readonly requests: Array<{ method: string; url: string; headers: Record<string, string>; body: unknown }> = [];
  readonly payments = new Map<string, Record<string, unknown>>();
  private sessions = 0;
  down = false;

  readonly fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    this.requests.push({ method, url, headers, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (this.down) throw new TypeError('fetch failed');
    const reply = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (method === 'POST' && url === 'https://test.dodopayments.com/checkouts') {
      const id = `cks_test${++this.sessions}`;
      return reply({ session_id: id, checkout_url: `https://test.checkout.dodopayments.com/session/${id}` });
    }
    const m = /^https:\/\/test\.dodopayments\.com\/payments\/([^/?]+)$/.exec(url);
    if (method === 'GET' && m) {
      const p = this.payments.get(decodeURIComponent(m[1]!));
      return p ? reply(p) : reply({ code: 'NOT_FOUND', message: 'Payment not found' }, 404);
    }
    return reply({ message: 'Not found' }, 404);
  }) as typeof fetch;

  /** A payment through checkout session `session`, for `product`. */
  pay(session: string | null, product: string, more: { status?: string; amount?: number; metadata?: Record<string, string> } = {}): string {
    const id = `pay_test${this.payments.size + 1}`;
    this.payments.set(id, {
      payment_id: id,
      business_id: 'bus_test',
      status: more.status ?? 'succeeded',
      checkout_session_id: session,
      product_cart: [{ product_id: product, quantity: 1 }],
      total_amount: more.amount ?? 3900,
      currency: 'USD',
      metadata: more.metadata ?? {},
      customer: { customer_id: 'cus_test', email: 'someone@example.com', name: 'Someone' },
    });
    return id;
  }

  lastSession(): string {
    return `cks_test${this.sessions}`;
  }
}

/** A webhook as Dodo Payments signs it (Standard Webhooks). */
function signed(event: unknown, opts: { secret?: string; at?: number; id?: string } = {}): { payload: string; headers: Record<string, string> } {
  const payload = JSON.stringify(event);
  const id = opts.id ?? `msg_${Math.random().toString(36).slice(2)}`;
  const timestamp = String(Math.floor((opts.at ?? Date.now()) / 1000));
  const signature = createHmac('sha256', webhookKey(opts.secret ?? HOOK_SECRET)).update(`${id}.${timestamp}.${payload}`).digest('base64');
  return { payload, headers: { 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': `v1,${signature}`, 'content-type': 'application/json' } };
}

/** Sent from Dodo's servers: our host name, and none of a browser's headers. */
async function deliver(app: HostedTestApp, event: unknown, opts: Parameters<typeof signed>[1] = {}, headers: Record<string, string> = {}) {
  const s = signed(event, opts);
  return app.app.inject({ method: 'POST', url: '/api/billing/webhook', headers: { host: BROWSER.host, ...s.headers, ...headers }, payload: s.payload });
}

const succeeded = (paymentId: string) => ({ business_id: 'bus_test', type: 'payment.succeeded', timestamp: new Date().toISOString(), data: { payload_type: 'Payment', payment_id: paymentId } });

async function withDodo(env: Record<string, string> = {}): Promise<{ t: HostedTestApp; dodo: FakeDodo }> {
  const dodo = new FakeDodo();
  t = await makeHostedApp({ ...DODO_ENV, ...env }, { secrets: DODO_SECRETS, paymentsFetch: dodo.fetch });
  return { t, dodo };
}

describe('plans configuration', () => {
  const base = { PERFECT_SUIT_MODE: 'hosted', PERFECT_SUIT_PUBLIC_ORIGIN: 'https://suit.example.com' };
  const plans = (env: Record<string, string> = {}) => loadConfig({ ...base, ...env } as NodeJS.ProcessEnv).hosted!.plans;

  it('needs a pass by default, at dollar prices, with no online payment until it is set up', () => {
    expect(plans()).toEqual({ required: true, prices: { '14d': 25, '1m': 39, '3m': 89 }, currency: 'USD', contact: null, dodo: null });
    expect(plans({ PERFECT_SUIT_PLANS: 'off' }).required).toBe(false);
    expect(() => plans({ PERFECT_SUIT_PLANS: 'free' })).toThrow(/on or off/);
  });

  it('takes prices without a currency sign, and needs all three in another currency', () => {
    expect(plans({ PERFECT_SUIT_PRICE_1M: '11.99' }).prices['1m']).toBe(11.99);
    expect(() => plans({ PERFECT_SUIT_PRICE_1M: '$12' })).toThrow(/without a currency sign/);
    expect(() => plans({ PERFECT_SUIT_PRICE_1M: '0' })).toThrow(/PRICE_1M/);
    expect(() => plans({ PERFECT_SUIT_PLAN_CURRENCY: 'INR', PERFECT_SUIT_PRICE_1M: '999' })).toThrow(/PERFECT_SUIT_PRICE_14D is required/);
    expect(plans({ PERFECT_SUIT_PLAN_CURRENCY: 'inr', PERFECT_SUIT_PRICE_14D: '499', PERFECT_SUIT_PRICE_1M: '899', PERFECT_SUIT_PRICE_3M: '1999' })).toMatchObject({
      currency: 'INR',
      prices: { '14d': 499, '1m': 899, '3m': 1999 },
    });
    expect(() => plans({ PERFECT_SUIT_PLAN_CURRENCY: 'dollars' })).toThrow(/three-letter/);
    expect(() => plans({ PERFECT_SUIT_BILLING_CONTACT: 'not an address' })).toThrow(/email/);
    expect(plans({ PERFECT_SUIT_BILLING_CONTACT: 'help@suit.example.com' }).contact).toBe('help@suit.example.com');
  });

  it('sets up Dodo Payments only completely: a mode and three different products', () => {
    expect(plans(DODO_ENV).dodo).toEqual({ mode: 'test', products: { '14d': 'pdt_fourteen', '1m': 'pdt_month', '3m': 'pdt_quarter' } });
    expect(() => plans({ PERFECT_SUIT_DODO_MODE: 'test' })).toThrow(/PRODUCT_14D is required/);
    expect(() => plans(PRODUCTS)).toThrow(/test or live/);
    expect(() => plans({ ...DODO_ENV, PERFECT_SUIT_DODO_PRODUCT_3M: 'pdt_month' })).toThrow(/its own/);
    expect(() => plans({ ...DODO_ENV, PERFECT_SUIT_PLANS: 'off' })).toThrow(/PLANS is off/);
  });

  it('needs both Dodo secrets with online payment, refuses them without it, and scrubs them from the environment', () => {
    const ai = { provider: 'anthropic-api' as const };
    const env = { ANTHROPIC_API_KEY: 'sk-ant-x', PERFECT_SUIT_SECRET: SECRET };
    expect(() => loadHostedSecrets({ ...env } as NodeJS.ProcessEnv, false, ai, { payments: true })).toThrow(/API key/);
    expect(() => loadHostedSecrets({ ...env, PERFECT_SUIT_DODO_API_KEY: DODO_KEY } as NodeJS.ProcessEnv, false, ai, { payments: true })).toThrow(/webhook signing secret/);
    expect(() => loadHostedSecrets({ ...env, ...DODO_SECRETS, PERFECT_SUIT_DODO_WEBHOOK_SECRET: 'whsec_short' } as NodeJS.ProcessEnv, false, ai, { payments: true })).toThrow(/whsec_/);
    expect(() => loadHostedSecrets({ ...env, PERFECT_SUIT_DODO_API_KEY: DODO_KEY } as NodeJS.ProcessEnv, false, ai)).toThrow(/online payment isn’t/);
    const all = { ...env, ...DODO_SECRETS, DODO_PAYMENTS_API_KEY: 'x', DODO_PAYMENTS_WEBHOOK_KEY: 'y' } as NodeJS.ProcessEnv;
    const s = loadHostedSecrets(all, true, ai, { payments: true });
    expect(s.payments()?.apiKey).toBe(DODO_KEY);
    expect(s.payments()?.webhookKey.equals(webhookKey(HOOK_SECRET))).toBe(true);
    for (const name of ['PERFECT_SUIT_DODO_API_KEY', 'PERFECT_SUIT_DODO_WEBHOOK_SECRET', 'DODO_PAYMENTS_API_KEY', 'DODO_PAYMENTS_WEBHOOK_KEY']) expect(all[name], name).toBeUndefined();
    expect(JSON.stringify(s)).not.toContain(DODO_KEY);
    // The prefix is optional; what follows is the key.
    expect(webhookKey(HOOK_SECRET.slice('whsec_'.length)).equals(webhookKey(HOOK_SECRET))).toBe(true);
  });
});

describe('without a pass', () => {
  it('shows the prices before sign-up, and a new account has no pass (there is no free trial)', async () => {
    t = await makeHostedApp();
    const session = (await t.browser().get('/api/auth/session')).json();
    expect(session.pricing.plans).toEqual([
      { id: '14d', name: '14 days', days: 14, price: 25, currency: 'USD' },
      { id: '1m', name: '1 month', days: 30, price: 39, currency: 'USD' },
      { id: '3m', name: '3 months', days: 90, price: 89, currency: 'USD' },
    ]);
    expect(session.pricing.dailyAiCalls).toBe(60);
    const b = await t.signedIn('ana@example.com', undefined, { pass: false });
    expect((await b.get('/api/system/status')).json().account.pass).toEqual({ required: true, active: false, until: null, current: null });
  });

  it('refuses every request that would start AI work or fetch a job, before storing anything', async () => {
    t = await makeHostedApp();
    const b = await t.signedIn('ana@example.com', undefined, { pass: false });
    const id = '00000000-0000-4000-8000-000000000000';
    const refused: Array<[string, unknown]> = [
      ['/api/profile/resume', {}],
      ['/api/profile/resume-text', { text: RESUME_TEXT }],
      [`/api/profile/versions/${id}/analyze`, {}],
      ['/api/jobs/retrieve', { url: 'https://boards.greenhouse.io/example/jobs/1' }],
      ['/api/fittings', { source: 'text', text: JOB_TEXT }],
      [`/api/fittings/${id}/rematch`, {}],
      [`/api/fittings/${id}/retry`, {}],
      [`/api/fittings/${id}/generate`, {}],
      [`/api/applications/${id}/screen`, {}],
    ];
    for (const [url, body] of refused) {
      const res = await b.send('POST', url, body);
      expect(res.statusCode, url).toBe(402);
      expect(res.json().error, url).toMatchObject({ code: 'PASS_REQUIRED', message: 'This needs a pass.' });
    }
    expect(t.ai.calls).toHaveLength(0);
    expect((await b.get('/api/profile')).json().profile).toBeNull();
    expect((await b.get('/api/fittings')).json()).toEqual([]);
    // Everything else still works: reading, settings, leaving.
    for (const url of ['/api/profile', '/api/applications', '/api/settings', '/api/activity', '/api/billing']) expect((await b.get(url)).statusCode, url).toBe(200);
    expect((await b.send('PATCH', '/api/settings', { model: 'opus' })).statusCode).toBe(200);
  });

  it('stops AI calls that get past the door, unless work under way is finishing just after a pass ended', async () => {
    t = await makeHostedApp();
    const b = await t.signedIn('ana@example.com', undefined, { pass: false });
    const id = await t.idOf(b);
    const ctx = t.runtime.acquire(id);
    const ask = () => ctx.ai.generate({ task: 'profile.extract', system: 's', prompt: 'p', schema: { parse: (x: unknown) => x } as never, model: 'sonnet', effort: 'low', timeoutMs: 5000 });
    await expect(ask()).rejects.toMatchObject({ code: 'PASS_REQUIRED' });
    expect(t.ai.calls).toHaveLength(0);
    expect(t.runtime.accounts.aiCallsToday(id)).toBe(0);

    t.runtime.accounts.grantPass(id, { plan: '14d', days: 14, source: 'admin' });
    expect(() => t!.runtime.billing.requirePass(id)).not.toThrow();
    await later(14 * DAY + PASS_GRACE_MS / 2, async () => {
      expect(() => t!.runtime.billing.requirePass(id)).toThrow(/ended/);
      expect(() => t!.runtime.billing.requirePass(id, PASS_GRACE_MS)).not.toThrow();
    });
    await later(14 * DAY + PASS_GRACE_MS + 60_000, async () => {
      expect(() => t!.runtime.billing.requirePass(id, PASS_GRACE_MS)).toThrow(/ended/);
    });
    t.runtime.release(id);
  });

  it('asks for no pass when plans are off', async () => {
    t = await makeHostedApp({ PERFECT_SUIT_PLANS: 'off' });
    const b = await t.signedIn('ana@example.com', undefined, { pass: false });
    expect((await t.browser().get('/api/auth/session')).json().pricing).toBeNull();
    expect((await b.get('/api/system/status')).json().account.pass).toMatchObject({ required: false, active: false });
    expect((await b.get('/api/billing')).statusCode).toBe(404);
    const res = await b.send('POST', '/api/profile/resume-text', { text: RESUME_TEXT });
    expect(res.statusCode).toBe(200);
    expect((await settle(b, res.json().operation)).status).toBe('succeeded');
  });
});

describe('passes', () => {
  // These move the clock weeks ahead, so sign-ins last their longest (30 days).
  const LONG_SIGN_IN = { PERFECT_SUIT_SESSION_DAYS: '30' };

  it('lets a person with a pass work, until it ends; then their work stays readable', async () => {
    t = await makeHostedApp(LONG_SIGN_IN);
    const b = await t.signedIn('ana@example.com', undefined, { pass: '14d' });
    const res = await b.send('POST', '/api/profile/resume-text', { text: RESUME_TEXT });
    expect((await settle(b, res.json().operation)).status).toBe('succeeded');
    const pass = (await b.get('/api/system/status')).json().account.pass;
    expect(pass).toMatchObject({ required: true, active: true, current: { plan: '14d', name: '14 days' } });
    expect(Date.parse(pass.until) - Date.now()).toBeGreaterThan(14 * DAY - 60_000);

    await later(14 * DAY + 60_000, async () => {
      const after = await b.send('POST', '/api/fittings', { source: 'text', text: JOB_TEXT });
      expect(after.statusCode).toBe(402);
      expect(after.json().error.message).toBe('Your pass has ended.');
      expect((await b.get('/api/profile')).json().profile).not.toBeNull();
      expect((await b.get('/api/system/status')).json().account.pass).toMatchObject({ active: false, current: null });
    });
  });

  it('queues a pass bought while another runs, and ends access when the operator ends it', async () => {
    t = await makeHostedApp(LONG_SIGN_IN);
    const b = await t.signedIn('ana@example.com', undefined, { pass: '14d' });
    const id = await t.idOf(b);
    t.runtime.accounts.grantPass(id, { plan: '1m', days: 30, source: 'admin', note: 'paid by bank transfer' });
    const view = (await b.get('/api/billing')).json();
    expect(view.passes.map((p: { name: string; status: string }) => [p.name, p.status])).toEqual([
      ['1 month', 'queued'],
      ['14 days', 'running'],
    ]);
    expect(Date.parse(view.passes[0].startsAt)).toBe(Date.parse(view.passes[1].endsAt));
    expect(Date.parse(view.pass.until) - Date.parse(view.passes[1].startsAt)).toBe(44 * DAY);
    // Still running after the first pass ends.
    await later(20 * DAY, async () => {
      expect((await b.get('/api/system/status')).json().account.pass).toMatchObject({ active: true, current: { name: '1 month' } });
    });

    expect(t.runtime.accounts.endAccess(id, 'ended by the operator')).toBe(2);
    expect((await b.send('POST', '/api/fittings', { source: 'text', text: JOB_TEXT })).statusCode).toBe(402);
    expect((await b.get('/api/billing')).json().passes.map((p: { status: string }) => p.status)).toEqual(['withdrawn', 'withdrawn']);
  });
});

describe('buying a pass online', () => {
  it('says how to buy one when online payment isn’t set up', async () => {
    t = await makeHostedApp({ PERFECT_SUIT_BILLING_CONTACT: 'help@suit.example.test' });
    const b = await t.signedIn('ana@example.com', undefined, { pass: false });
    const view = (await b.get('/api/billing')).json();
    expect(view).toMatchObject({ payments: null, contact: 'help@suit.example.test', dailyAiCalls: 60, passes: [] });
    const res = await b.send('POST', '/api/billing/checkout', { plan: '1m' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({ code: 'PAYMENTS_NOT_OPEN', action: 'To buy a pass, write to help@suit.example.test.' });
    // Without online payment there is nobody to send webhooks, and the route takes none.
    expect((await deliver(t, succeeded('pay_x'))).statusCode).toBe(403);
  });

  it('opens a checkout for the plan’s product, then adds the pass once the payment is confirmed', async () => {
    const { t, dodo } = await withDodo();
    const b = await t.signedIn('ana@example.com', undefined, { pass: false });
    const id = await t.idOf(b);
    expect((await b.get('/api/billing')).json().payments).toEqual({ provider: 'Dodo Payments', test: true });
    expect((await b.send('POST', '/api/billing/checkout', { plan: 'year' })).statusCode).toBe(400);
    const res = await b.send('POST', '/api/billing/checkout', { plan: '1m' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ url: 'https://test.checkout.dodopayments.com/session/cks_test1' });
    const sent = dodo.requests[0]!;
    expect(sent).toMatchObject({ method: 'POST', url: 'https://test.dodopayments.com/checkouts' });
    expect(sent.headers.authorization).toBe(`Bearer ${DODO_KEY}`);
    expect(sent.body).toEqual({
      product_cart: [{ product_id: 'pdt_month', quantity: 1 }],
      customer: { email: 'ana@example.com' },
      return_url: 'https://suit.example.test/plans/return',
      cancel_url: 'https://suit.example.test/plans',
      metadata: { account_id: id, plan: '1m' },
    });

    // Back from checkout while the bank is still deciding.
    const paymentId = dodo.pay('cks_test1', 'pdt_month', { status: 'processing' });
    expect((await b.send('POST', '/api/billing/confirm', { paymentId })).json()).toEqual({ state: 'pending' });
    expect((await b.get('/api/system/status')).json().account.pass.active).toBe(false);
    dodo.payments.get(paymentId)!.status = 'succeeded';
    const done = (await b.send('POST', '/api/billing/confirm', { paymentId })).json();
    expect(done).toMatchObject({ state: 'granted', pass: { active: true, current: { plan: '1m', name: '1 month' } } });
    // The webhook arrives too, twice: still one pass.
    expect((await deliver(t, succeeded(paymentId))).statusCode).toBe(200);
    expect((await deliver(t, succeeded(paymentId))).statusCode).toBe(200);
    const view = (await b.get('/api/billing')).json();
    expect(view.passes).toHaveLength(1);
    expect(view.passes[0]).toMatchObject({ name: '1 month', source: 'payment', paid: { amount: 39, currency: 'USD' }, status: 'running' });
    expect((await b.send('POST', '/api/fittings', { source: 'text', text: JOB_TEXT })).statusCode).not.toBe(402);
  });

  it('adds the pass from the webhook alone, and only for the plan’s own product', async () => {
    const { t, dodo } = await withDodo();
    const ana = await t.signedIn('ana@example.com', undefined, { pass: false });
    await ana.send('POST', '/api/billing/checkout', { plan: '3m' });
    const cheap = dodo.pay(dodo.lastSession(), 'pdt_fourteen', { amount: 2500 });
    expect((await deliver(t, succeeded(cheap))).statusCode).toBe(200);
    expect((await ana.get('/api/system/status')).json().account.pass.active).toBe(false);

    await ana.send('POST', '/api/billing/checkout', { plan: '3m' });
    const paid = dodo.pay(dodo.lastSession(), 'pdt_quarter', { amount: 8900 });
    expect((await deliver(t, succeeded(paid))).statusCode).toBe(200);
    const pass = (await ana.get('/api/system/status')).json().account.pass;
    expect(pass).toMatchObject({ active: true, current: { name: '3 months' } });
    expect(Date.parse(pass.until) - Date.now()).toBeGreaterThan(90 * DAY - 60_000);
  });

  it('matches a payment by the metadata it carries when this server no longer has its session', async () => {
    const { t, dodo } = await withDodo();
    const b = await t.signedIn('ana@example.com', undefined, { pass: false });
    const id = await t.idOf(b);
    const paymentId = dodo.pay('cks_unknown', 'pdt_fourteen', { metadata: { account_id: id, plan: '14d' }, amount: 2500 });
    expect((await deliver(t, succeeded(paymentId))).statusCode).toBe(200);
    expect((await b.get('/api/system/status')).json().account.pass).toMatchObject({ active: true, current: { name: '14 days' } });
  });

  it('never lets one person confirm or learn about another person’s payment', async () => {
    const { t, dodo } = await withDodo();
    const ana = await t.signedIn('ana@example.com', undefined, { pass: false });
    const ben = await t.signedIn('ben@example.com', undefined, { pass: false });
    await ana.send('POST', '/api/billing/checkout', { plan: '1m' });
    const paymentId = dodo.pay(dodo.lastSession(), 'pdt_month');
    expect((await ben.send('POST', '/api/billing/confirm', { paymentId })).statusCode).toBe(404);
    expect((await ben.get('/api/system/status')).json().account.pass.active).toBe(false);
    expect((await ana.send('POST', '/api/billing/confirm', { paymentId })).json().state).toBe('granted');
    expect((await ben.send('POST', '/api/billing/confirm', { paymentId })).statusCode).toBe(404);
    expect((await ben.send('POST', '/api/billing/confirm', { paymentId: 'pay_nobody' })).statusCode).toBe(404);
    expect((await ben.send('POST', '/api/billing/confirm', { paymentId: '../payments' })).statusCode).toBe(400);
  });

  it('refuses webhooks that aren’t signed with the secret, are old, or lack their headers', async () => {
    const { t, dodo } = await withDodo();
    const b = await t.signedIn('ana@example.com', undefined, { pass: false });
    await b.send('POST', '/api/billing/checkout', { plan: '1m' });
    const paymentId = dodo.pay(dodo.lastSession(), 'pdt_month');
    const forged = `whsec_${Buffer.from('somebody else’s key, not ours at all').toString('base64')}`;
    expect((await deliver(t, succeeded(paymentId), { secret: forged })).statusCode).toBe(401);
    expect((await deliver(t, succeeded(paymentId), { at: Date.now() - 10 * 60_000 })).statusCode).toBe(401);
    const s = signed(succeeded(paymentId));
    const tampered = await t.app.inject({ method: 'POST', url: '/api/billing/webhook', headers: { host: BROWSER.host, ...s.headers }, payload: s.payload.replace('payment.succeeded', 'payment.succeeded ') });
    expect(tampered.statusCode).toBe(401);
    const bare = await t.app.inject({ method: 'POST', url: '/api/billing/webhook', headers: { host: BROWSER.host, 'content-type': 'application/json' }, payload: s.payload });
    expect(bare.statusCode).toBe(401);
    // A rotated secret: one valid signature among several is enough.
    const both = signed(succeeded(paymentId));
    const other = createHmac('sha256', webhookKey(forged)).update('x').digest('base64');
    both.headers['webhook-signature'] = `v1,${other} ${both.headers['webhook-signature']}`;
    expect((await b.get('/api/system/status')).json().account.pass.active).toBe(false);
    const ok = await t.app.inject({ method: 'POST', url: '/api/billing/webhook', headers: { host: BROWSER.host, ...both.headers }, payload: both.payload });
    expect(ok.statusCode).toBe(200);
    expect((await b.get('/api/system/status')).json().account.pass.active).toBe(true);
  });

  it('asks for the webhook again when Dodo can’t be reached, and ignores payments it can’t match', async () => {
    const { t, dodo } = await withDodo();
    const b = await t.signedIn('ana@example.com', undefined, { pass: false });
    await b.send('POST', '/api/billing/checkout', { plan: '1m' });
    const paymentId = dodo.pay(dodo.lastSession(), 'pdt_month');
    dodo.down = true;
    expect((await deliver(t, succeeded(paymentId))).statusCode).toBe(502);
    expect((await b.send('POST', '/api/billing/checkout', { plan: '1m' })).json().error.code).toBe('PAYMENTS_UNAVAILABLE');
    dodo.down = false;
    expect((await deliver(t, succeeded(paymentId))).statusCode).toBe(200);
    expect((await b.get('/api/system/status')).json().account.pass.active).toBe(true);
    // Unknown payments and other events are acknowledged and change nothing.
    expect((await deliver(t, succeeded('pay_unknown'))).statusCode).toBe(200);
    expect((await deliver(t, { type: 'payment.failed', data: { payment_id: paymentId } })).statusCode).toBe(200);
    expect((await b.get('/api/billing')).json().passes).toHaveLength(1);
  });

  it('takes back a refunded pass, but keeps one only partly refunded', async () => {
    const { t, dodo } = await withDodo();
    const b = await t.signedIn('ana@example.com', undefined, { pass: false });
    await b.send('POST', '/api/billing/checkout', { plan: '1m' });
    const first = dodo.pay(dodo.lastSession(), 'pdt_month');
    await deliver(t, succeeded(first));
    await b.send('POST', '/api/billing/checkout', { plan: '14d' });
    const second = dodo.pay(dodo.lastSession(), 'pdt_fourteen', { amount: 2500 });
    await deliver(t, succeeded(second));
    const refund = (paymentId: string, partial: boolean) => ({ type: 'refund.succeeded', data: { payload_type: 'Refund', refund_id: 'ref_1', payment_id: paymentId, is_partial: partial } });

    expect((await deliver(t, refund(second, true))).statusCode).toBe(200);
    expect((await b.get('/api/billing')).json().passes.map((p: { status: string }) => p.status)).toEqual(['queued', 'running']);
    expect((await deliver(t, refund(first, false))).statusCode).toBe(200);
    // The queued pass moves up and runs now.
    const view = (await b.get('/api/billing')).json();
    expect(view.passes.map((p: { name: string; status: string }) => [p.name, p.status])).toEqual([
      ['14 days', 'running'],
      ['1 month', 'refunded'],
    ]);
    expect(Date.parse(view.pass.until) - Date.now()).toBeLessThan(14 * DAY + 60_000);
    expect((await deliver(t, refund(second, false))).statusCode).toBe(200);
    expect((await b.send('POST', '/api/fittings', { source: 'text', text: JOB_TEXT })).statusCode).toBe(402);
  });

  it('never sends Dodo’s key or webhook secret to a browser, and its webhook is the only route without a session', async () => {
    const { t, dodo } = await withDodo();
    const anon = t.browser();
    for (const url of ['/api/billing']) expect((await anon.get(url)).statusCode).toBe(401);
    for (const url of ['/api/billing/checkout', '/api/billing/confirm']) expect((await anon.send('POST', url, {})).statusCode).toBe(401);
    const b = await t.signedIn('ana@example.com', undefined, { pass: false });
    await b.send('POST', '/api/billing/checkout', { plan: '1m' });
    await b.send('POST', '/api/billing/confirm', { paymentId: dodo.pay(dodo.lastSession(), 'pdt_month') });
    await b.get('/api/billing');
    await b.get('/api/system/status');
    const all = t.bodies.join('\n');
    expect(all).not.toContain(DODO_KEY);
    expect(all).not.toContain(HOOK_SECRET.slice('whsec_'.length));
    expect(all).not.toContain('pdt_');
  });
});
