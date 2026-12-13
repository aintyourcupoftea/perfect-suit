import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { parseInput } from '../http/validate.ts';
import { normalizeEmail, type Account } from './accounts.ts';
import { needsPass, passRequired, WEBHOOK_PATH } from './billing.ts';
import { dummyHash, hashPassword, MAX_PASSWORD, passwordProblem, verifyPassword } from './passwords.ts';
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

function tooMany(seconds: number): AppError {
  return new AppError('RATE_LIMITED', 'Too many attempts. Please wait and try again.', { status: 429, action: `Try again in ${Math.max(1, Math.ceil(seconds / 60))} minute(s).`, details: { retryAfterSeconds: seconds } });
}

const badLogin = (): AppError => new AppError('BAD_CREDENTIALS', 'That email and password don’t match an account.', { status: 401 });

export function registerHostedAuth(app: FastifyInstance, runtime: HostedRuntime): void {
  const secure = runtime.hosted.publicOrigin.startsWith('https://');
  const cookieName = secure ? COOKIE_SECURE : COOKIE_PLAIN;
  const maxAge = 30 * 24 * 3600;

  const tokenOf = (req: FastifyRequest): string | null => {
    const header = req.headers.cookie;
    if (!header) return null;
    for (const part of header.split(';')) {
      const eq = part.indexOf('=');
      if (eq < 0) continue;
      if (part.slice(0, eq).trim() === cookieName) return part.slice(eq + 1).trim() || null;
    }
    return null;
  };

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
    req.account = session.account;
  });
  app.addHook('onResponse', async (req) => release(req));
  app.addHook('onRequestAbort', async (req) => release(req));

  app.get('/api/auth/session', async (req) => ({
    mode: 'hosted' as const,
    signup: runtime.hosted.signup,
    account: req.account ? { id: req.account.id, email: req.account.email } : null,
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
    const body = parseInput(z.object({ current: Password, next: Password }).strict(), req.body);
    const user = runtime.accounts.byId(account.id);
    if (!user || !(await verifyPassword(body.current, user.passwordHash))) {
      throw new AppError('BAD_CREDENTIALS', 'Your current password isn’t right.', { status: 400 });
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
    const body = parseInput(z.object({ password: Password, confirm: z.literal('DELETE MY ACCOUNT') }).strict(), req.body);
    const user = runtime.accounts.byId(account.id);
    if (!user || !(await verifyPassword(body.password, user.passwordHash))) {
      throw new AppError('BAD_CREDENTIALS', 'That password isn’t right.', { status: 400 });
    }
    release(req);
    await runtime.deleteAccount(user.id);
    clearCookie(reply);
    return { ok: true };
  });
}
