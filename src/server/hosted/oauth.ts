import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/*
 * Sign in with Google, GitHub or LinkedIn: the OAuth 2.0 authorization-code
 * flow, run entirely on the server (the browser never sees a provider
 * token).
 *
 * Each sign-in carries a random `state`, and a PKCE verifier where the
 * provider supports it. Both live in a short-lived cookie signed with a key
 * derived from the server secret, so a callback is accepted only in the
 * browser that started it, within ten minutes. The provider's tokens are
 * used once, to read who the person is, and then dropped: nothing from the
 * provider is stored except its id for the person and the email it vouched
 * for.
 */

export const PROVIDER_IDS = ['google', 'github', 'linkedin'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const PROVIDER_NAMES: Record<ProviderId, string> = { google: 'Google', github: 'GitHub', linkedin: 'LinkedIn' };

export const isProviderId = (value: string): value is ProviderId => (PROVIDER_IDS as readonly string[]).includes(value);

/** Who the provider says signed in. */
export interface ProviderProfile {
  /** The provider's stable id for the person; never their email, which can change. */
  subject: string;
  email: string | null;
  /** The provider confirmed the person controls this email. */
  emailVerified: boolean;
}

interface ProviderSpec {
  authorizeUrl: string;
  tokenUrl: string;
  scope: string;
  /** LinkedIn's web sign-in doesn't take PKCE; its client secret and `state` protect the exchange. */
  pkce: boolean;
  extraParams?: Record<string, string>;
  profile(accessToken: string, get: (url: string, accessToken: string) => Promise<unknown>): Promise<ProviderProfile>;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

const SPECS: Record<ProviderId, ProviderSpec> = {
  google: {
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scope: 'openid email',
    pkce: true,
    extraParams: { prompt: 'select_account' },
    async profile(token, get) {
      const info = (await get('https://openidconnect.googleapis.com/v1/userinfo', token)) as Record<string, unknown>;
      const subject = str(info.sub);
      if (!subject) throw new OAuthError('provider', 'Google didn’t say who signed in.');
      return { subject, email: str(info.email), emailVerified: info.email_verified === true };
    },
  },
  github: {
    authorizeUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    scope: 'user:email',
    pkce: true,
    extraParams: { allow_signup: 'true' },
    async profile(token, get) {
      const user = (await get('https://api.github.com/user', token)) as Record<string, unknown>;
      const id = user.id;
      if (typeof id !== 'number' && typeof id !== 'string') throw new OAuthError('provider', 'GitHub didn’t say who signed in.');
      // The profile's public email may be missing or unverified: the primary, verified address is the one to trust.
      const emails = await get('https://api.github.com/user/emails', token);
      const list = Array.isArray(emails) ? (emails as Array<Record<string, unknown>>) : [];
      const primary = list.find((e) => e.primary === true && e.verified === true && str(e.email));
      return { subject: String(id), email: primary ? String(primary.email) : null, emailVerified: Boolean(primary) };
    },
  },
  linkedin: {
    authorizeUrl: 'https://www.linkedin.com/oauth/v2/authorization',
    tokenUrl: 'https://www.linkedin.com/oauth/v2/accessToken',
    scope: 'openid email',
    pkce: false,
    async profile(token, get) {
      const info = (await get('https://api.linkedin.com/v2/userinfo', token)) as Record<string, unknown>;
      const subject = str(info.sub);
      if (!subject) throw new OAuthError('provider', 'LinkedIn didn’t say who signed in.');
      return { subject, email: str(info.email), emailVerified: info.email_verified === true };
    },
  },
};

/** Why a sign-in didn't finish, as a short code for the sign-in page; the message is for the server log. */
export type OAuthFailure = 'cancelled' | 'expired' | 'provider' | 'no-email' | 'use-password' | 'invite' | 'closed' | 'disabled' | 'taken' | 'unavailable' | 'reauth';

export class OAuthError extends Error {
  readonly code: OAuthFailure;
  constructor(code: OAuthFailure, message: string) {
    super(message);
    this.name = 'OAuthError';
    this.code = code;
  }
}

/** What a sign-in in progress remembers between leaving for the provider and coming back. */
export interface OAuthTransaction {
  provider: ProviderId;
  state: string;
  verifier: string;
  /** Sign in (or create an account), or connect the provider to the account `userId`. */
  intent: 'signin' | 'link';
  userId?: string;
  invite?: string;
  issuedAt: number;
}

export const TRANSACTION_MS = 10 * 60_000;

export interface OAuthClientOptions {
  publicOrigin: string;
  serverSecret: Buffer;
  clients: Partial<Record<ProviderId, { clientId: string; clientSecret: () => string }>>;
  /** Tests answer the providers themselves. */
  fetch?: typeof fetch;
}

export class OAuthClient {
  private readonly key: Buffer;
  private readonly fetchFn: typeof fetch;
  private readonly opts: OAuthClientOptions;

  constructor(opts: OAuthClientOptions) {
    this.opts = opts;
    // Its own key, so a signature made here can't stand in for anything else the server secret signs.
    this.key = createHmac('sha256', opts.serverSecret).update('oauth-transaction-v1').digest();
    this.fetchFn = opts.fetch ?? fetch;
  }

  /** The providers this server is set up for, in a fixed order. */
  providers(): ProviderId[] {
    return PROVIDER_IDS.filter((id) => this.opts.clients[id]);
  }

  enabled(id: ProviderId): boolean {
    return Boolean(this.opts.clients[id]);
  }

  redirectUri(id: ProviderId): string {
    return `${this.opts.publicOrigin}/auth/${id}/callback`;
  }

  /** A new sign-in: where to send the browser, and the signed cookie value that must come back with it. */
  begin(provider: ProviderId, rest: Pick<OAuthTransaction, 'intent' | 'userId' | 'invite'>): { url: string; cookie: string } {
    const client = this.opts.clients[provider];
    if (!client) throw new OAuthError('unavailable', `${PROVIDER_NAMES[provider]} sign-in isn’t set up.`);
    const spec = SPECS[provider];
    const tx: OAuthTransaction = { provider, state: randomBytes(24).toString('base64url'), verifier: randomBytes(48).toString('base64url'), ...rest, issuedAt: Date.now() };
    const url = new URL(spec.authorizeUrl);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', client.clientId);
    url.searchParams.set('redirect_uri', this.redirectUri(provider));
    url.searchParams.set('scope', spec.scope);
    url.searchParams.set('state', tx.state);
    if (spec.pkce) {
      url.searchParams.set('code_challenge', createHash('sha256').update(tx.verifier).digest('base64url'));
      url.searchParams.set('code_challenge_method', 'S256');
    }
    for (const [k, v] of Object.entries(spec.extraParams ?? {})) url.searchParams.set(k, v);
    return { url: url.toString(), cookie: this.seal(tx) };
  }

  /** The sign-in this callback belongs to, if its cookie is genuine, fresh and for the same provider and state. */
  resume(cookie: string | null, provider: ProviderId, state: string | undefined): OAuthTransaction {
    const tx = cookie ? this.open(cookie) : null;
    if (!tx || tx.provider !== provider) throw new OAuthError('expired', 'No sign-in in progress for this provider in this browser.');
    if (Date.now() - tx.issuedAt > TRANSACTION_MS) throw new OAuthError('expired', 'The sign-in took longer than ten minutes.');
    const a = Buffer.from(state ?? '');
    const b = Buffer.from(tx.state);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new OAuthError('expired', 'The sign-in’s state didn’t match.');
    return tx;
  }

  /** Trades the one-time code for a token, then asks the provider who signed in. */
  async finish(tx: OAuthTransaction, code: string): Promise<ProviderProfile> {
    const client = this.opts.clients[tx.provider];
    if (!client) throw new OAuthError('unavailable', `${PROVIDER_NAMES[tx.provider]} sign-in isn’t set up.`);
    const spec = SPECS[tx.provider];
    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.redirectUri(tx.provider),
      client_id: client.clientId,
      client_secret: client.clientSecret(),
    });
    if (spec.pkce) form.set('code_verifier', tx.verifier);
    const res = await this.call(spec.tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: form.toString() });
    const token = str((res as Record<string, unknown>).access_token);
    if (!token) throw new OAuthError('provider', `${PROVIDER_NAMES[tx.provider]} didn’t accept the sign-in code (${str((res as Record<string, unknown>).error) ?? 'no token'}).`);
    return spec.profile(token, (url, accessToken) => this.call(url, { headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' } }));
  }

  private async call(url: string, init: RequestInit): Promise<unknown> {
    let res: Response;
    try {
      // GitHub's API refuses requests without a User-Agent.
      res = await this.fetchFn(url, { ...init, headers: { 'user-agent': 'PerfectSuit', ...(init.headers as Record<string, string>) }, redirect: 'error', signal: AbortSignal.timeout(15_000) });
    } catch (err) {
      throw new OAuthError('provider', `Couldn’t reach ${new URL(url).host}: ${(err as Error).message}`);
    }
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const reason = body && typeof body === 'object' ? (str((body as Record<string, unknown>).error) ?? '') : '';
      throw new OAuthError('provider', `${new URL(url).host} answered ${res.status}${reason ? ` (${reason})` : ''}.`);
    }
    if (body === null || typeof body !== 'object') throw new OAuthError('provider', `${new URL(url).host} sent something other than JSON.`);
    return body;
  }

  private seal(tx: OAuthTransaction): string {
    const body = Buffer.from(JSON.stringify(tx)).toString('base64url');
    return `${body}.${createHmac('sha256', this.key).update(body).digest('base64url')}`;
  }

  private open(cookie: string): OAuthTransaction | null {
    const dot = cookie.indexOf('.');
    if (dot < 1) return null;
    const body = cookie.slice(0, dot);
    const sig = Buffer.from(cookie.slice(dot + 1));
    const want = Buffer.from(createHmac('sha256', this.key).update(body).digest('base64url'));
    if (sig.length !== want.length || !timingSafeEqual(sig, want)) return null;
    try {
      const tx = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as OAuthTransaction;
      return isProviderId(tx.provider) && typeof tx.state === 'string' && typeof tx.verifier === 'string' && typeof tx.issuedAt === 'number' ? tx : null;
    } catch {
      return null;
    }
  }
}
