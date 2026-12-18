import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { parseInput } from '../http/validate.ts';
import { normalizeEmail, type Account } from './accounts.ts';
import { needsPass, passRequired, WEBHOOK_PATH } from './billing.ts';
import { dummyHash, hashPassword, MAX_PASSWORD, passwordProblem, verifyPassword } from './passwords.ts';
import { isProviderId, OAuthError, PROVIDER_NAMES, TRANSACTION_MS, type OAuthFailure, type OAuthTransaction, type ProviderId } from './oauth.ts';
import type { HostedRuntime } from './runtime.ts';

/** API paths anyone may call without signing in. Everything else under /api/ needs a session. The webhook checks its sender's signature instead. */
const PUBLIC_API = new Set(['/api/health', '/api/auth/session', '/api/auth/login', '/api/auth/signup', WEBHOOK_PATH]);

const MINUTE = 60_000;
/** Tighter limits for the requests that cost the most (AI work, uploads, fetching other sites). */
const PATH_LIMITS: Array<{ test: (method: string, path: string) => boolean; key: string; limit: number; windowMs: number }> = [
  { test: (m, p) => m === 'POST' && p === '/api/jobs/retrieve', key: 'retrieve', limit: 30, windowMs: 10 * MINUTE },
  { test: (m, p) => m === 'POST' && p.startsWith('/api/profile/resume'), key: 'resume', limit: 20, windowMs: 60 * MINUTE },
  { test: (m, p) => m !== 'GET' && /\/preview$/.test(p), key: 'preview', limit: 120, windowMs: 10 * MINUTE },
];

const Email = z.string().trim().max(254).email('Enter a valid email address.');
const Password = z.string().min(1).max(MAX_PASSWORD);

const COOKIE_SECURE = '__Host-ps_session';
const COOKIE_PLAIN = 'ps_session';
/** The provider sign-in in progress. Lax, not Strict: it has to come back on the provider's cross-site redirect. */
const OAUTH_COOKIE_SECURE = '__Host-ps_oauth';
const OAUTH_COOKIE_PLAIN = 'ps_oauth';

/** Without a password to ask for, these need a sign-in this recent: deleting the account, setting a first password, connecting a provider. */
export const RECENT_SIGN_IN_MS = 10 * MINUTE;

const reauth = (): AppError =>
  new AppError('REAUTH_REQUIRED', 'For your safety, sign in again first.', { status: 403, action: 'Sign out, sign back in, and try again within ten minutes.' });

function tooMany(seconds: number): AppError {
  return new AppError('RATE_LIMITED', 'Too many attempts. Please wait and try again.', { status: 429, action: `Try again in ${Math.max(1, Math.ceil(seconds / 60))} minute(s).`, details: { retryAfterSeconds: seconds } });
}

const badLogin = (): AppError => new AppError('BAD_CREDENTIALS', 'That email and password don’t match an account.', { status: 401 });

export function registerHostedAuth(app: FastifyInstance, runtime: HostedRuntime): void {
  const secure = runtime.hosted.publicOrigin.startsWith('https://');
  const cookieName = secure ? COOKIE_SECURE : COOKIE_PLAIN;
  const oauthCookie = secure ? OAUTH_COOKIE_SECURE : OAUTH_COOKIE_PLAIN;
  const maxAge = 30 * 24 * 3600;

  const cookieOf = (req: FastifyRequest, name: string): string | null => {
    const header = req.headers.cookie;
    if (!header) return null;
    for (const part of header.split(';')) {
      const eq = part.indexOf('=');
      if (eq < 0) continue;
      if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim() || null;
    }
    return null;
  };
  const tokenOf = (req: FastifyRequest): string | null => cookieOf(req, cookieName);

  const setCookie = (reply: FastifyReply, token: string): void => {
    reply.header('set-cookie', `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`);
  };
  const clearCookie = (reply: FastifyReply): void => {
    reply.header('set-cookie', `${cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`);
  };

  const limit = (key: string, max: number, windowMs: number): void => {
    const wait = runtime.limiter.hit(key, max, windowMs);
    if (wait > 0) throw tooMany(wait);
  };

  const signIn = (reply: FastifyReply, account: Account): { account: { id: string; email: string } } => {
    const { token } = runtime.accounts.startSession(account.id);
    setCookie(reply, token);
    return { account: { id: account.id, email: account.email } };
  };

  // Every API request: who is asking, and the context holding only their data.
  // Only requests that opened the person's context release it, and each only once.
  const holding = new WeakMap<FastifyRequest, string>();
  // When each request's sign-in happened.
  const signedInAt = new WeakMap<FastifyRequest, string>();
  const recentSignIn = (req: FastifyRequest): boolean => {
    const at = signedInAt.get(req);
    return at !== undefined && Date.now() - Date.parse(at) <= RECENT_SIGN_IN_MS;
  };
  const release = (req: FastifyRequest): void => {
    const id = holding.get(req);
    if (id === undefined) return;
    holding.delete(req);
    runtime.release(id);
  };

  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0] ?? '';
    if (!path.startsWith('/api/')) return;
    const token = tokenOf(req);
    const session = token ? runtime.accounts.session(token) : null;
    if (PUBLIC_API.has(path)) {
      req.account = session?.account ?? null;
      return;
    }
    if (!session) {
      if (token) clearCookie(reply);
      return reply.code(401).send(new AppError('UNAUTHENTICATED', 'Please sign in.', { status: 401 }).toBody());
    }
    const id = session.account.id;
    let wait = runtime.limiter.hit(`api:${id}`, 600, MINUTE);
    for (const rule of PATH_LIMITS) {
      if (wait === 0 && rule.test(req.method, path)) wait = runtime.limiter.hit(`${rule.key}:${id}`, rule.limit, rule.windowMs);
    }
    if (wait > 0) {
      reply.header('retry-after', String(wait));
      return reply.code(429).send(tooMany(wait).toBody());
    }
    // No pass, no new AI work: refused before anything is stored or started.
    if (runtime.billing.required && needsPass(req.method, path) && !runtime.accounts.hasAccess(id)) {
      return reply.code(402).send(passRequired(runtime.accounts.access(id).until !== null).toBody());
    }
    req.ctx = runtime.acquire(id);
    holding.set(req, id);
    signedInAt.set(req, session.startedAt);
    req.account = session.account;
  });
  app.addHook('onResponse', async (req) => release(req));
  app.addHook('onRequestAbort', async (req) => release(req));

  app.get('/api/auth/session', async (req) => ({
    mode: 'hosted' as const,
    signup: runtime.hosted.signup,
    account: req.account ? { id: req.account.id, email: req.account.email } : null,
    // The sign-in providers set up on this server, for the sign-in page's buttons.
    providers: runtime.oauth.providers().map((id) => ({ id, name: PROVIDER_NAMES[id] })),
    // The prices, for anyone deciding whether to sign up.
    pricing: runtime.billing.required ? { plans: runtime.billing.offers(), contact: runtime.billing.contact, dailyAiCalls: runtime.hosted.dailyAiCalls } : null,
  }));

  app.post('/api/auth/signup', async (req, reply) => {
    limit(`signup:${req.ip}`, 5, 60 * MINUTE);
    const mode = runtime.hosted.signup;
    if (mode === 'closed') throw new AppError('SIGNUP_CLOSED', 'New accounts aren’t being created right now.', { status: 403 });
    const body = parseInput(z.object({ email: Email, password: Password, invite: z.string().trim().max(100).optional() }).strict(), req.body);
    const email = normalizeEmail(body.email);
    const problem = passwordProblem(body.password, email);
    if (problem) throw new AppError('WEAK_PASSWORD', problem, { status: 400 });
    if (mode === 'invite' && (!body.invite || !runtime.accounts.inviteUsable(body.invite))) {
      throw new AppError('INVITE_REQUIRED', 'That invite code isn’t valid.', { status: 403, action: 'Check the code you were sent; each one works once.' });
    }
    if (runtime.accounts.count() >= runtime.hosted.maxUsers) throw new AppError('SIGNUP_FULL', 'New accounts aren’t being created right now.', { status: 403 });
    if (runtime.accounts.byEmail(email)) throw new AppError('EMAIL_TAKEN', 'That email can’t be used to create an account.', { status: 409, action: 'Sign in instead.' });
    const hash = await hashPassword(body.password);
    let account: Account | null;
    try {
      account = mode === 'invite' ? runtime.accounts.createWithInvite(email, hash, body.invite!) : runtime.accounts.create(email, hash);
    } catch (err) {
      if (/UNIQUE/i.test((err as Error).message)) throw new AppError('EMAIL_TAKEN', 'That email can’t be used to create an account.', { status: 409, action: 'Sign in instead.' });
      throw err;
    }
    if (!account) throw new AppError('INVITE_REQUIRED', 'That invite code isn’t valid.', { status: 403 });
    return signIn(reply, account);
  });

  app.post('/api/auth/login', async (req, reply) => {
    const body = parseInput(z.object({ email: z.string().trim().max(254), password: Password }).strict(), req.body);
    const email = normalizeEmail(body.email);
    limit(`login-ip:${req.ip}`, 30, 15 * MINUTE);
    limit(`login-email:${email}`, 10, 15 * MINUTE);
    const user = runtime.accounts.byEmail(email);
    // An unknown email costs the same time as a wrong password, so neither reveals which accounts exist.
    const ok = await verifyPassword(body.password, user?.passwordHash ?? (await dummyHash()));
    if (!user || !ok || user.disabled) throw badLogin();
    runtime.limiter.reset(`login-email:${email}`);
    return signIn(reply, user);
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = tokenOf(req);
    if (token) runtime.accounts.endSession(token);
    clearCookie(reply);
    return { ok: true };
  });

  app.post('/api/auth/password', async (req, reply) => {
    const account = req.account!;
    limit(`password:${account.id}`, 10, 60 * MINUTE);
    const body = parseInput(z.object({ current: Password.optional(), next: Password }).strict(), req.body);
    const user = runtime.accounts.byId(account.id);
    if (!user) throw new AppError('BAD_CREDENTIALS', 'Your current password isn’t right.', { status: 400 });
    if (user.hasPassword) {
      if (body.current === undefined || !(await verifyPassword(body.current, user.passwordHash))) {
        throw new AppError('BAD_CREDENTIALS', 'Your current password isn’t right.', { status: 400 });
      }
    } else if (!recentSignIn(req)) {
      // A first password for an account made through a provider: there's no old one to ask for.
      throw reauth();
    }
    const problem = passwordProblem(body.next, user.email);
    if (problem) throw new AppError('WEAK_PASSWORD', problem, { status: 400 });
    runtime.accounts.setPassword(user.id, await hashPassword(body.next));
    // Every other device is signed out; this one gets a fresh session.
    return signIn(reply, user);
  });

  app.delete('/api/auth/account', async (req, reply) => {
    const account = req.account!;
    limit(`password:${account.id}`, 10, 60 * MINUTE);
    const body = parseInput(z.object({ password: Password.optional(), confirm: z.literal('DELETE MY ACCOUNT') }).strict(), req.body);
    const user = runtime.accounts.byId(account.id);
    if (!user) throw new AppError('BAD_CREDENTIALS', 'That password isn’t right.', { status: 400 });
    if (user.hasPassword) {
      if (body.password === undefined || !(await verifyPassword(body.password, user.passwordHash))) {
        throw new AppError('BAD_CREDENTIALS', 'That password isn’t right.', { status: 400 });
      }
    } else if (!recentSignIn(req)) {
      throw reauth();
    }
    release(req);
    await runtime.deleteAccount(user.id);
    clearCookie(reply);
    return { ok: true };
  });

  // ---- Sign in with Google, GitHub or LinkedIn -------------------------
  //
  // These live outside /api/ on purpose: the provider sends the browser back
  // with a cross-site navigation, which the API refuses. They change nothing
  // until the provider's answer is checked against the signed cookie this
  // browser got when it set off.

  const providerOf = (raw: string): ProviderId => {
    if (!isProviderId(raw) || !runtime.oauth.enabled(raw)) throw new AppError('NOT_FOUND', 'Not found.', { status: 404 });
    return raw;
  };
  const setOAuthCookie = (reply: FastifyReply, value: string): void => {
    reply.header('set-cookie', `${oauthCookie}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(TRANSACTION_MS / 1000)}${secure ? '; Secure' : ''}`);
  };
  const clearOAuthCookie = (reply: FastifyReply): void => {
    reply.header('set-cookie', `${oauthCookie}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`);
  };
  /** Back to the page the person came from, with a short code it can explain. */
  const backTo = (reply: FastifyReply, intent: OAuthTransaction['intent'], result: OAuthFailure | 'linked', provider: ProviderId): FastifyReply =>
    reply.redirect(`${intent === 'link' ? '/settings' : '/signin'}?auth=${result}&provider=${provider}`, 303);

  app.get('/auth/:provider/start', async (req, reply) => {
    const provider = providerOf((req.params as { provider: string }).provider);
    const query = parseInput(z.object({ intent: z.enum(['signin', 'link']).default('signin'), invite: z.string().trim().max(100).optional() }), req.query);
    limit(`oauth-start:${req.ip}`, 30, 15 * MINUTE);
    let userId: string | undefined;
    if (query.intent === 'link') {
      // Same-site navigation from Settings, so the session cookie comes along.
      const token = tokenOf(req);
      const session = token ? runtime.accounts.session(token) : null;
      if (!session) return reply.redirect('/signin', 303);
      if (Date.now() - Date.parse(session.startedAt) > RECENT_SIGN_IN_MS) return backTo(reply, 'link', 'reauth', provider);
      userId = session.account.id;
    }
    const { url, cookie } = runtime.oauth.begin(provider, { intent: query.intent, userId, invite: query.invite || undefined });
    setOAuthCookie(reply, cookie);
    return reply.redirect(url, 303);
  });

  app.get('/auth/:provider/callback', async (req, reply) => {
    const provider = providerOf((req.params as { provider: string }).provider);
    const query = (req.query ?? {}) as Record<string, unknown>;
    const pick = (k: string): string | undefined => (typeof query[k] === 'string' ? (query[k] as string).slice(0, 2048) : undefined);
    limit(`oauth-callback:${req.ip}`, 60, 15 * MINUTE);
    clearOAuthCookie(reply);
    let tx: OAuthTransaction;
    try {
      tx = runtime.oauth.resume(cookieOf(req, oauthCookie), provider, pick('state'));
    } catch (err) {
      req.log.info({ provider, reason: (err as Error).message }, 'provider sign-in refused');
      return backTo(reply, 'signin', 'expired', provider);
    }
    try {
      // The person said no, or the provider couldn't sign them in.
      if (pick('error') || !pick('code')) throw new OAuthError('cancelled', `The provider returned ${pick('error') ?? 'no code'}.`);
      const profile = await runtime.oauth.finish(tx, pick('code')!);
      // Only an email the provider checked is ever kept or matched.
      const email = profile.emailVerified && profile.email ? normalizeEmail(profile.email) : null;

      if (tx.intent === 'link') {
        const user = tx.userId ? runtime.accounts.byId(tx.userId) : null;
        if (!user || user.disabled) throw new OAuthError('expired', 'The account to connect is gone.');
        const owner = runtime.accounts.byIdentity(provider, profile.subject);
        if (owner && owner.id !== user.id) throw new OAuthError('taken', 'That provider account is connected to another Perfect Suit account.');
        if (!owner && !runtime.accounts.addIdentity(user.id, provider, profile.subject, email)) throw new OAuthError('taken', 'This account already has a different one connected.');
        return backTo(reply, 'link', 'linked', provider);
      }

      let account = runtime.accounts.byIdentity(provider, profile.subject);
      if (!account) {
        if (!email) throw new OAuthError('no-email', 'The provider didn’t share a verified email address.');
        const existing = runtime.accounts.byEmail(email);
        if (existing) {
          // Linking by email is safe only if that account's email was itself proven by a provider.
          if (existing.disabled) throw new OAuthError('disabled', 'That account is turned off.');
          if (!runtime.accounts.emailProven(existing.id)) throw new OAuthError('use-password', 'An account with a password already uses this email.');
          if (!runtime.accounts.addIdentity(existing.id, provider, profile.subject, email)) throw new OAuthError('taken', 'That account already has a different one connected.');
          account = existing;
        } else {
          const mode = runtime.hosted.signup;
          if (mode === 'closed' || runtime.accounts.count() >= runtime.hosted.maxUsers) throw new OAuthError('closed', 'New accounts aren’t being created.');
          if (mode === 'invite' && (!tx.invite || !runtime.accounts.inviteUsable(tx.invite))) throw new OAuthError('invite', 'A new account needs a valid invite code.');
          limit(`signup:${req.ip}`, 5, 60 * MINUTE);
          account = runtime.accounts.createFromIdentity(email, provider, profile.subject, mode === 'invite' ? tx.invite : undefined);
          if (!account) throw new OAuthError(mode === 'invite' ? 'invite' : 'taken', 'The account couldn’t be created.');
        }
      }
      if (account.disabled) throw new OAuthError('disabled', 'That account is turned off.');
      const { token } = runtime.accounts.startSession(account.id);
      setCookie(reply, token);
      // A page of our own, not a redirect: the session cookie is SameSite=Strict, and a browser
      // doesn't send it on a redirect that began on another site. This page's own move to "/" does.
      return reply
        .type('text/html; charset=utf-8')
        .send('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/"><title>Signing you in…</title></head><body><p>Signing you in… <a href="/">Continue</a></p></body></html>');
    } catch (err) {
      if (!(err instanceof OAuthError)) throw err;
      req.log.info({ provider, code: err.code, reason: err.message }, 'provider sign-in didn’t finish');
      return backTo(reply, tx.intent, err.code, provider);
    }
  });

  app.delete('/api/auth/identities/:provider', async (req) => {
    const account = req.account!;
    const provider = (req.params as { provider: string }).provider;
    const user = runtime.accounts.byId(account.id)!;
    const connected = runtime.accounts.identities(account.id);
    if (!connected.some((i) => i.provider === provider)) throw new AppError('NOT_FOUND', 'That isn’t connected.', { status: 404 });
    // Never the last way in.
    if (!user.hasPassword && connected.length < 2) {
      throw new AppError('LAST_SIGN_IN', 'This is the only way you sign in.', { status: 409, action: 'Set a password or connect another provider first.' });
    }
    runtime.accounts.removeIdentity(account.id, provider);
    return { ok: true };
  });
}
