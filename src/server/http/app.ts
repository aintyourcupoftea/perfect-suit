import Fastify, { LogController, type FastifyError, type FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { AppConfig } from '../config.ts';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import type { Account } from '../hosted/accounts.ts';
import { registerHostedAuth } from '../hosted/auth-routes.ts';
import { WEBHOOK_PATH } from '../hosted/billing.ts';
import { registerBillingRoutes } from '../hosted/billing-routes.ts';
import type { HostedRuntime } from '../hosted/runtime.ts';
import type { Workspaces } from '../workspaces.ts';
import { registerSecurity } from './security.ts';
import { registerSystemRoutes } from './routes/system.ts';
import { registerProfileRoutes } from './routes/profile.ts';
import { registerFittingRoutes } from './routes/fittings.ts';
import { registerApplicationRoutes } from './routes/applications.ts';
import { registerOperationRoutes } from './routes/operations.ts';
import { registerWorkspaceRoutes } from './routes/workspaces.ts';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

declare module 'fastify' {
  interface FastifyRequest {
    /** The data this request may touch: the active profile locally, the signed-in person's own when hosted. */
    ctx: AppContext;
    /** Hosted: the signed-in person, or null. Always null locally. */
    account: Account | null;
  }
}

/** What the server is running as. Routes read their context from the request, never from a shared variable. */
export type AppHost = { mode: 'local'; config: AppConfig; workspaces: Workspaces } | { mode: 'hosted'; config: AppConfig; runtime: HostedRuntime };

export interface BuildOptions {
  extraOrigins?: string[];
  logger?: boolean;
  /** Test hook: every route registered, so tests can check that each one is guarded. */
  collectRoutes?: Array<{ method: string; url: string }>;
}

/** The local, single-person app (the default). */
export async function buildApp(workspaces: Workspaces, opts: BuildOptions = {}): Promise<FastifyInstance> {
  return build({ mode: 'local', config: workspaces.ctx.config, workspaces }, opts);
}

/** The hosted, many-person server. */
export async function buildHostedApp(runtime: HostedRuntime, opts: BuildOptions = {}): Promise<FastifyInstance> {
  return build({ mode: 'hosted', config: runtime.config, runtime }, opts);
}

/** A hop count becomes the function form Fastify's types accept: trust the nearest `n` proxies. */
function fastifyTrustProxy(value: boolean | number | string): boolean | string | ((address: string, hop: number) => boolean) {
  if (typeof value === 'number') return (_address, hop) => hop < value;
  return value;
}

async function build(host: AppHost, opts: BuildOptions): Promise<FastifyInstance> {
  const config = host.config;
  const hosted = host.mode === 'hosted';
  const app = Fastify({
    logger:
      opts.logger === false
        ? false
        : {
            level: config.logLevel,
            redact: ['req.headers.cookie', 'req.headers.authorization', 'req.headers["x-api-key"]', 'res.headers["set-cookie"]'],
            serializers: {
              req: (req) => ({ method: req.method, url: req.url.split('?')[0] }),
            },
          },
    // No per-request log lines: URLs and timings only matter when something fails.
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 2 * 1024 * 1024,
    // Hosted behind a TLS-terminating proxy, the client's address comes from the proxy; locally no proxy is trusted.
    trustProxy: hosted ? fastifyTrustProxy(config.hosted!.trustProxy) : false,
    // Generated ids, never echo user-controlled request ids.
    requestIdHeader: false,
    // Slow or idle clients can't hold connections open indefinitely.
    connectionTimeout: hosted ? 120_000 : 0,
    requestTimeout: hosted ? 120_000 : 0,
  });

  if (opts.collectRoutes) {
    const out = opts.collectRoutes;
    app.addHook('onRoute', (r) => {
      for (const method of [r.method].flat()) out.push({ method, url: r.url });
    });
  }
  app.decorateRequest('ctx', null as unknown as AppContext);
  app.decorateRequest('account', null);

  registerSecurity(app, {
    port: config.port,
    extraOrigins: hosted ? [] : (opts.extraOrigins ?? []),
    publicOrigin: hosted ? config.hosted!.publicOrigin : undefined,
    webhooks: host.mode === 'hosted' && host.runtime.billing.payments ? [WEBHOOK_PATH] : [],
  });

  app.setErrorHandler((err: FastifyError | AppError, req, reply) => {
    if (err instanceof AppError) {
      if (err.status >= 500) req.log.warn({ code: err.code }, 'request failed');
      const body = err.toBody();
      // Hosted: details are for the server's own logs, never for the browser (rate-limit timing excepted).
      if (hosted && err.code !== 'RATE_LIMITED') delete body.error.details;
      return reply.code(err.status).send(body);
    }
    const fe = err as FastifyError;
    if (fe.code === 'FST_REQ_FILE_TOO_LARGE' || fe.statusCode === 413) {
      return reply.code(413).send(new AppError('TOO_LARGE', 'That file or request is too large.', { status: 413 }).toBody());
    }
    if (fe.statusCode && fe.statusCode >= 400 && fe.statusCode < 500) {
      return reply.code(fe.statusCode).send({ error: { code: 'BAD_REQUEST', message: 'The request could not be processed.', action: null } });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.code(500).send({
      error: { code: 'INTERNAL', message: 'Something went wrong on our side.', action: hosted ? 'Try again in a moment.' : 'Try again. If it keeps happening, restart Perfect Suit.' },
    });
  });

  await app.register(multipart, {
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 4, parts: 6, fieldSize: 1024 },
  });

  if (host.mode === 'local') {
    const workspaces = host.workspaces;
    // Always the active profile: the context forwards to whichever one is active.
    app.addHook('onRequest', async (req) => {
      req.ctx = workspaces.ctx;
    });
    app.get('/api/auth/session', async () => ({ mode: 'local' as const, signup: null, account: null }));
    registerWorkspaceRoutes(app, workspaces);
  } else {
    // Sign-in, and the per-person context for every other API request.
    registerHostedAuth(app, host.runtime);
    // Plans and passes, and the payment service's webhooks.
    await registerBillingRoutes(app, host.runtime);
  }
  registerSystemRoutes(app, host);
  registerProfileRoutes(app);
  registerFittingRoutes(app);
  registerApplicationRoutes(app, host);
  registerOperationRoutes(app);

  const dist = config.webDistDir;
  const hasWeb = dist !== null && existsSync(join(dist, 'index.html'));
  if (hasWeb) {
    // Resolve files per request (not a startup snapshot), so a rebuild while running is picked up.
    await app.register(fastifyStatic, {
      root: dist,
      wildcard: true,
      index: ['index.html'],
      // Never serve source maps, even if a build left one behind.
      allowedPath: (path) => !path.endsWith('.map'),
      // v10 calls this as fn(reply, path, stat).
      setHeaders: (reply: { header(name: string, value: string): unknown }, path: string) => {
        reply.header('cache-control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  }

  app.setNotFoundHandler((req, reply) => {
    const path = req.url.split('?')[0] ?? '';
    // Missing files are real 404s; only extension-less app routes fall back to the SPA shell.
    if (req.url.startsWith('/api/') || req.method !== 'GET' || /\.[a-z0-9]{1,8}$/i.test(path)) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Not found.', action: null } });
    }
    if (hasWeb) return reply.type('text/html; charset=utf-8').sendFile('index.html');
    return reply
      .code(503)
      .type('text/plain; charset=utf-8')
      .send('The Perfect Suit interface has not been built yet. Run `npm run build` (or `npm start`, which builds it for you).');
  });

  return app;
}
