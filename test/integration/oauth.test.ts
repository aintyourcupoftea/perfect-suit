import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/server/config.ts';
import type { ProviderId } from '../../src/server/hosted/oauth.ts';
import { loadHostedSecrets } from '../../src/server/hosted/secrets.ts';
import { API_KEY, BROWSER, makeHostedApp, SECRET, type HostedTestApp } from '../helpers/hosted.ts';

let t: HostedTestApp | null = null;
afterEach(async () => {
  await t?.close();
  t = null;
});

const MINUTE = 60_000;
const CLIENT_SECRETS = {
  PERFECT_SUIT_GOOGLE_CLIENT_SECRET: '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R-REACH-A-BROWSER',
  PERFECT_SUIT_GITHUB_CLIENT_SECRET: 'github-secret-THAT-MUST-NEVER-REACH-A-BROWSER',
  PERFECT_SUIT_LINKEDIN_CLIENT_SECRET: 'linkedin-secret-THAT-MUST-NEVER-REACH-A-BROWSER',
};
const CLIENT_IDS = {
  PERFECT_SUIT_GOOGLE_CLIENT_ID: '1234-abc.apps.googleusercontent.com',
  PERFECT_SUIT_GITHUB_CLIENT_ID: 'Iv1.github-client',
  PERFECT_SUIT_LINKEDIN_CLIENT_ID: '86linkedinclient',
};

interface Person {
  subject: string;
  email: string | null;
  verified: boolean;
}

/** Google, GitHub and LinkedIn as far as the app uses them: the token exchange and who signed in. */
class FakeProviders {
  readonly requests: Array<{ url: string; method: string; headers: Record<string, string>; body: string }> = [];
  /** The person behind each one-time code. */
  readonly codes = new Map<string, Person>();
  private readonly tokens = new Map<string, Person>();

  readonly fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const body = init?.body ? String(init.body) : '';
    this.requests.push({ url, method, headers, body });
    const reply = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
    if (method === 'POST') {
      const code = new URLSearchParams(body).get('code') ?? '';
      const person = this.codes.get(code);
      this.codes.delete(code);
      if (!person) return reply({ error: 'invalid_grant' }, 400);
      const token = `tok-${Math.random().toString(36).slice(2)}`;
      this.tokens.set(token, person);
      return reply({ access_token: token, token_type: 'Bearer' });
    }
    const person = this.tokens.get((headers.authorization ?? '').replace(/^Bearer /, ''));
    if (!person) return reply({ message: 'Bad credentials' }, 401);
    if (url === 'https://api.github.com/user') return reply({ id: Number(person.subject), login: 'someone', email: null });
    if (url === 'https://api.github.com/user/emails') {
      return reply([
        { email: 'old-unverified@example.com', primary: false, verified: false },
        ...(person.email ? [{ email: person.email, primary: true, verified: person.verified }] : []),
      ]);
    }
    return reply({ sub: person.subject, email: person.email, email_verified: person.verified });
  }) as typeof fetch;
}

async function setUp(env: Record<string, string> = {}): Promise<{ t: HostedTestApp; providers: FakeProviders }> {
  const providers = new FakeProviders();
  t = await makeHostedApp({ ...CLIENT_IDS, ...env }, { secrets: CLIENT_SECRETS, oauthFetch: providers.fetch });
  return { t, providers };
}

const cookiesOf = (res: { headers: Record<string, unknown> }): string[] => {
  const set = res.headers['set-cookie'];
  return (Array.isArray(set) ? set : set ? [set] : []).map(String);
};
const cookie = (res: { headers: Record<string, unknown> }, name: string): string | null => {
  const line = cookiesOf(res).find((c) => c.startsWith(`${name}=`));
  const value = line?.split(';')[0]!.slice(name.length + 1);
  return value ? value : null;
};

interface Trip {
  start: Awaited<ReturnType<HostedTestApp['app']['inject']>>;
  callback: Awaited<ReturnType<HostedTestApp['app']['inject']>>;
  /** The session cookie the callback set, as a Cookie header. */
  session: string | null;
  authorize: URL;
}

/** One round trip: our start page, the provider (who says `person` signed in), and back. */
async function signInWith(
  app: HostedTestApp,
  providers: FakeProviders,
  provider: ProviderId,
  person: Person,
  opts: { query?: string; session?: string | null; state?: (s: string) => string; tx?: (c: string) => string; callbackQuery?: string } = {},
): Promise<Trip> {
  const start = await app.app.inject({
    method: 'GET',
    url: `/auth/${provider}/start${opts.query ? `?${opts.query}` : ''}`,
    headers: { host: BROWSER.host, 'sec-fetch-site': 'same-origin', ...(opts.session ? { cookie: opts.session } : {}) },
  });
  expect(start.statusCode).toBe(303);
  const authorize = new URL(String(start.headers.location));
  const tx = cookie(start, '__Host-ps_oauth');
  const code = `code-${Math.random().toString(36).slice(2)}`;
  providers.codes.set(code, person);
  const state = authorize.searchParams.get('state') ?? '';
  const query = opts.callbackQuery ?? `code=${code}&state=${encodeURIComponent(opts.state ? opts.state(state) : state)}`;
  const jar = [tx ? `__Host-ps_oauth=${opts.tx ? opts.tx(tx) : tx}` : '', opts.session ?? ''].filter(Boolean).join('; ');
  // The provider sends the browser back: a cross-site navigation.
  const callback = await app.app.inject({
    method: 'GET',
    url: `/auth/${provider}/callback?${query}`,
    headers: { host: BROWSER.host, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', ...(jar ? { cookie: jar } : {}) },
  });
  const token = cookie(callback, '__Host-ps_session');
  return { start, callback, session: token ? `__Host-ps_session=${token}` : null, authorize };
}

async function whoIs(app: HostedTestApp, session: string | null): Promise<string | null> {
  const res = await app.app.inject({ method: 'GET', url: '/api/auth/session', headers: { ...BROWSER, ...(session ? { cookie: session } : {}) } });
  return res.json().account?.email ?? null;
}

const status = async (app: HostedTestApp, session: string) =>
  (await app.app.inject({ method: 'GET', url: '/api/system/status', headers: { ...BROWSER, cookie: session } })).json().account;

const send = (app: HostedTestApp, session: string, method: 'POST' | 'DELETE', url: string, body?: unknown) =>
  app.app.inject({
    method,
    url,
    headers: { ...BROWSER, cookie: session, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    payload: body === undefined ? undefined : JSON.stringify(body),
  });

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

const ada: Person = { subject: '1001', email: 'Ada@Example.com', verified: true };

describe('sign-in provider configuration', () => {
  const base = { PERFECT_SUIT_MODE: 'hosted', PERFECT_SUIT_PUBLIC_ORIGIN: 'https://suit.example.com' };

  it('offers a provider only with both its client id and its secret, and keeps the secret out of the environment', () => {
    const config = loadConfig({ ...base, PERFECT_SUIT_GOOGLE_CLIENT_ID: CLIENT_IDS.PERFECT_SUIT_GOOGLE_CLIENT_ID } as NodeJS.ProcessEnv);
    expect(config.hosted!.signInWith).toEqual({ google: { clientId: CLIENT_IDS.PERFECT_SUIT_GOOGLE_CLIENT_ID } });
    expect(() => loadConfig({ ...base, PERFECT_SUIT_GITHUB_CLIENT_ID: 'has spaces' } as NodeJS.ProcessEnv)).toThrow(/client id/);

    const env = { ANTHROPIC_API_KEY: API_KEY, PERFECT_SUIT_SECRET: SECRET } as NodeJS.ProcessEnv;
    expect(() => loadHostedSecrets({ ...env }, false, undefined, { signInWith: ['google'] })).toThrow(/GOOGLE_CLIENT_SECRET/);
    expect(() => loadHostedSecrets({ ...env, PERFECT_SUIT_LINKEDIN_CLIENT_SECRET: 'x' }, false)).toThrow(/LINKEDIN_CLIENT_ID/);
    const all = { ...env, PERFECT_SUIT_GOOGLE_CLIENT_SECRET: CLIENT_SECRETS.PERFECT_SUIT_GOOGLE_CLIENT_SECRET };
    const s = loadHostedSecrets(all, true, undefined, { signInWith: ['google'] });
    expect(s.oauthSecret('google')).toBe(CLIENT_SECRETS.PERFECT_SUIT_GOOGLE_CLIENT_SECRET);
    expect(s.oauthSecret('github')).toBeNull();
    expect(all.PERFECT_SUIT_GOOGLE_CLIENT_SECRET).toBeUndefined();
  });

  it('lists only the providers set up, and has no sign-in routes for the others', async () => {
    t = await makeHostedApp({ PERFECT_SUIT_GITHUB_CLIENT_ID: CLIENT_IDS.PERFECT_SUIT_GITHUB_CLIENT_ID }, { secrets: { PERFECT_SUIT_GITHUB_CLIENT_SECRET: 'gh' } });
    const session = await t.browser().get('/api/auth/session');
    expect(session.json().providers).toEqual([{ id: 'github', name: 'GitHub' }]);
    const google = await t.app.inject({ method: 'GET', url: '/auth/google/start', headers: { host: BROWSER.host } });
    expect(google.statusCode).toBe(404);
  });
});

describe('sign in with a provider', () => {
  it('sends the browser to the provider with state, PKCE and a signed, short-lived cookie', async () => {
    const { t, providers } = await setUp();
    const google = await signInWith(t, providers, 'google', ada);
    const url = google.authorize;
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('client_id')).toBe(CLIENT_IDS.PERFECT_SUIT_GOOGLE_CLIENT_ID);
    expect(url.searchParams.get('redirect_uri')).toBe('https://suit.example.test/auth/google/callback');
    expect(url.searchParams.get('scope')).toBe('openid email');
    expect(url.searchParams.get('state')!.length).toBeGreaterThan(20);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    const set = cookiesOf(google.start).find((c) => c.startsWith('__Host-ps_oauth='))!;
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/SameSite=Lax/);
    expect(set).toMatch(/Secure/);
    expect(set).toMatch(/Max-Age=600/);

    // The verifier sent with the code matches the challenge sent to the provider.
    const exchange = providers.requests.find((r) => r.method === 'POST')!;
    const form = new URLSearchParams(exchange.body);
    expect(createHash('sha256').update(form.get('code_verifier')!).digest('base64url')).toBe(url.searchParams.get('code_challenge'));
    expect(form.get('client_secret')).toBe(CLIENT_SECRETS.PERFECT_SUIT_GOOGLE_CLIENT_SECRET);
    expect(form.get('redirect_uri')).toBe('https://suit.example.test/auth/google/callback');

    // LinkedIn's web sign-in takes no PKCE.
    const linkedin = await signInWith(t, providers, 'linkedin', { subject: 'li-1', email: 'li@example.com', verified: true });
    expect(linkedin.authorize.searchParams.has('code_challenge')).toBe(false);
    expect(new URLSearchParams(providers.requests.filter((r) => r.method === 'POST').at(-1)!.body).has('code_verifier')).toBe(false);
  });

  it('creates an account without a password on first sign-in, and signs the same person into it again', async () => {
    const { t, providers } = await setUp();
    const first = await signInWith(t, providers, 'google', ada);
    expect(first.callback.statusCode).toBe(200);
    expect(first.callback.headers['content-type']).toMatch(/text\/html/);
    // A same-site page moves the browser on, so the Strict session cookie is sent with it.
    expect(first.callback.body).toContain('http-equiv="refresh" content="0;url=/"');
    expect(cookiesOf(first.callback).some((c) => c.startsWith('__Host-ps_oauth=;'))).toBe(true);
    expect(await whoIs(t, first.session)).toBe('ada@example.com');
    const account = await status(t, first.session!);
    expect(account.signIn).toEqual({
      password: false,
      connected: [{ provider: 'google', email: 'ada@example.com' }],
      available: [
        { id: 'google', name: 'Google' },
        { id: 'github', name: 'GitHub' },
        { id: 'linkedin', name: 'LinkedIn' },
      ],
    });

    const again = await signInWith(t, providers, 'google', { ...ada, email: 'ada.new@example.com' });
    expect(await whoIs(t, again.session)).toBe('ada@example.com');
    expect(t.runtime.accounts.count()).toBe(1);
    // A password can't sign in to an account that has none.
    const login = await t.browser().send('POST', '/api/auth/login', { email: 'ada@example.com', password: 'any password at all' });
    expect(login.statusCode).toBe(401);
    for (const secret of Object.values(CLIENT_SECRETS)) expect(t.bodies.join('\n')).not.toContain(secret);
  });

  it('refuses a callback without this browser’s cookie, with the wrong state, or with a forged cookie', async () => {
    const { t, providers } = await setUp();
    const noCookie = await signInWith(t, providers, 'google', ada, { tx: () => '' });
    const wrongState = await signInWith(t, providers, 'google', ada, { state: (s) => `${s}x` });
    const forged = await signInWith(t, providers, 'google', ada, {
      tx: (c) => {
        const [body, sig] = c.split('.');
        const tx = JSON.parse(Buffer.from(body!, 'base64url').toString());
        return `${Buffer.from(JSON.stringify({ ...tx, intent: 'link', userId: 'someone-else' })).toString('base64url')}.${sig}`;
      },
    });
    for (const trip of [noCookie, wrongState, forged]) {
      expect(trip.callback.statusCode).toBe(303);
      expect(trip.callback.headers.location).toBe('/signin?auth=expired&provider=google');
      expect(trip.session).toBeNull();
    }
    expect(t.runtime.accounts.count()).toBe(0);
    // The code was never even traded.
    expect(providers.requests).toHaveLength(0);

    // More than ten minutes at the provider.
    const slow = await t.app.inject({ method: 'GET', url: '/auth/google/start', headers: { host: BROWSER.host } });
    const tx = cookie(slow, '__Host-ps_oauth')!;
    const state = new URL(String(slow.headers.location)).searchParams.get('state')!;
    const late = await later(11 * MINUTE, () =>
      t.app.inject({ method: 'GET', url: `/auth/google/callback?code=x&state=${state}`, headers: { host: BROWSER.host, cookie: `__Host-ps_oauth=${tx}` } }),
    );
    expect(late.headers.location).toBe('/signin?auth=expired&provider=google');
  });

  it('comes back to the sign-in page when the person cancels or the provider fails', async () => {
    const { t, providers } = await setUp();
    const cancelled = await signInWith(t, providers, 'github', ada, { callbackQuery: 'error=access_denied' });
    expect(cancelled.callback.headers.location).toMatch(/^\/signin\?auth=expired/);
    // With the state, the cancel is told apart from a stale sign-in.
    const start = await t.app.inject({ method: 'GET', url: '/auth/github/start', headers: { host: BROWSER.host } });
    const state = new URL(String(start.headers.location)).searchParams.get('state')!;
    const res = await t.app.inject({
      method: 'GET',
      url: `/auth/github/callback?error=access_denied&state=${state}`,
      headers: { host: BROWSER.host, cookie: `__Host-ps_oauth=${cookie(start, '__Host-ps_oauth')}` },
    });
    expect(res.headers.location).toBe('/signin?auth=cancelled&provider=github');

    const refused = await t.app.inject({ method: 'GET', url: '/auth/github/start', headers: { host: BROWSER.host } });
    const s2 = new URL(String(refused.headers.location)).searchParams.get('state')!;
    const failed = await t.app.inject({
      method: 'GET',
      url: `/auth/github/callback?code=unknown&state=${s2}`,
      headers: { host: BROWSER.host, cookie: `__Host-ps_oauth=${cookie(refused, '__Host-ps_oauth')}` },
    });
    expect(failed.headers.location).toBe('/signin?auth=provider&provider=github');
  });

  it('uses only a verified email: GitHub’s primary verified address, and nothing unverified', async () => {
    const { t, providers } = await setUp();
    const gh = await signInWith(t, providers, 'github', { subject: '42', email: 'octo@example.com', verified: true });
    expect(await whoIs(t, gh.session)).toBe('octo@example.com');
    expect(providers.requests.find((r) => r.url === 'https://api.github.com/user')!.headers['user-agent']).toBeTruthy();

    const unverified = await signInWith(t, providers, 'linkedin', { subject: 'li-9', email: 'someone@example.com', verified: false });
    expect(unverified.callback.headers.location).toBe('/signin?auth=no-email&provider=linkedin');
    expect(unverified.session).toBeNull();
  });

  it('won’t take over a password account by email, but lets its owner connect the provider in Settings', async () => {
    const { t, providers } = await setUp();
    const owner = await t.signedIn('ada@example.com');
    const attempt = await signInWith(t, providers, 'google', ada);
    expect(attempt.callback.headers.location).toBe('/signin?auth=use-password&provider=google');
    expect(attempt.session).toBeNull();
    expect(t.runtime.accounts.identities(await t.idOf(owner))).toEqual([]);

    // Signed in with the password, the owner connects Google.
    const linked = await signInWith(t, providers, 'google', ada, { query: 'intent=link', session: owner.cookie });
    expect(linked.callback.headers.location).toBe('/settings?auth=linked&provider=google');
    const viaGoogle = await signInWith(t, providers, 'google', ada);
    expect(await whoIs(t, viaGoogle.session)).toBe('ada@example.com');
    expect(t.runtime.accounts.count()).toBe(1);

    // The same Google account can't be connected to a second Perfect Suit account.
    const other = await t.signedIn('bea@example.com');
    const steal = await signInWith(t, providers, 'google', ada, { query: 'intent=link', session: other.cookie });
    expect(steal.callback.headers.location).toBe('/settings?auth=taken&provider=google');
  });

  it('asks for a recent sign-in before connecting a provider', async () => {
    const { t, providers } = await setUp();
    const owner = await t.signedIn('ada@example.com');
    const res = await later(11 * MINUTE, () => t.app.inject({ method: 'GET', url: '/auth/google/start?intent=link', headers: { host: BROWSER.host, cookie: owner.cookie! } }));
    expect(res.headers.location).toBe('/settings?auth=reauth&provider=google');
    expect(providers.requests).toHaveLength(0);
    const signedOut = await t.app.inject({ method: 'GET', url: '/auth/google/start?intent=link', headers: { host: BROWSER.host } });
    expect(signedOut.headers.location).toBe('/signin');
  });

  it('links a second provider by email when a provider already proved that email', async () => {
    const { t, providers } = await setUp();
    await signInWith(t, providers, 'google', ada);
    const viaGithub = await signInWith(t, providers, 'github', { subject: '77', email: 'ada@example.com', verified: true });
    expect(await whoIs(t, viaGithub.session)).toBe('ada@example.com');
    expect((await status(t, viaGithub.session!)).signIn.connected.map((c: { provider: string }) => c.provider)).toEqual(['google', 'github']);
  });

  it('follows the sign-up setting: invite codes, and no new accounts when closed', async () => {
    const invite = await setUp({ PERFECT_SUIT_SIGNUP: 'invite' });
    const without = await signInWith(invite.t, invite.providers, 'google', ada);
    expect(without.callback.headers.location).toBe('/signin?auth=invite&provider=google');
    const { code } = invite.t.runtime.accounts.createInvite({ days: 7 });
    const withCode = await signInWith(invite.t, invite.providers, 'google', ada, { query: `invite=${encodeURIComponent(code)}` });
    expect(await whoIs(invite.t, withCode.session)).toBe('ada@example.com');
    expect(invite.t.runtime.accounts.inviteUsable(code)).toBe(false);
    await invite.t.close();
    t = null;

    const closed = await setUp({ PERFECT_SUIT_SIGNUP: 'closed' });
    const res = await signInWith(closed.t, closed.providers, 'google', ada);
    expect(res.callback.headers.location).toBe('/signin?auth=closed&provider=google');
    expect(closed.t.runtime.accounts.count()).toBe(0);
  });

  it('never removes the last way in, and asks for a recent sign-in instead of a password', async () => {
    const { t, providers } = await setUp();
    const { session } = await signInWith(t, providers, 'google', ada);
    const last = await send(t, session!, 'DELETE', '/api/auth/identities/google');
    expect(last.statusCode).toBe(409);
    expect(last.json().error.code).toBe('LAST_SIGN_IN');

    // A first password needs no old one, only a recent sign-in.
    const stale = await later(11 * MINUTE, () => send(t, session!, 'POST', '/api/auth/password', { next: 'a brand new long password' }));
    expect(stale.json().error.code).toBe('REAUTH_REQUIRED');
    const set = await send(t, session!, 'POST', '/api/auth/password', { next: 'a brand new long password' });
    expect(set.statusCode).toBe(200);
    const fresh = cookie(set, '__Host-ps_session');
    const unlink = await send(t, `__Host-ps_session=${fresh}`, 'DELETE', '/api/auth/identities/google');
    expect(unlink.statusCode).toBe(200);
    expect((await t.browser().send('POST', '/api/auth/login', { email: 'ada@example.com', password: 'a brand new long password' })).statusCode).toBe(200);
  });

  it('deletes an account without a password only after a recent sign-in', async () => {
    const { t, providers } = await setUp();
    const { session } = await signInWith(t, providers, 'google', ada);
    const stale = await later(11 * MINUTE, () => send(t, session!, 'DELETE', '/api/auth/account', { confirm: 'DELETE MY ACCOUNT' }));
    expect(stale.json().error.code).toBe('REAUTH_REQUIRED');
    const done = await send(t, session!, 'DELETE', '/api/auth/account', { confirm: 'DELETE MY ACCOUNT' });
    expect(done.statusCode).toBe(200);
    expect(t.runtime.accounts.count()).toBe(0);
    // The provider identity went with it: the same person starts a fresh account.
    const again = await signInWith(t, providers, 'google', ada);
    expect(await whoIs(t, again.session)).toBe('ada@example.com');
  });
});
