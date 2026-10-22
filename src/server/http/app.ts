import Fastify, { LogController, type FastifyError, type FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from '../errors.ts';
import type { Workspaces } from '../workspaces.ts';
import { registerSecurity } from './security.ts';
import { registerSystemRoutes } from './routes/system.ts';
import { registerProfileRoutes } from './routes/profile.ts';
import { registerFittingRoutes } from './routes/fittings.ts';
import { registerApplicationRoutes } from './routes/applications.ts';
import { registerOperationRoutes } from './routes/operations.ts';
import { registerWorkspaceRoutes } from './routes/workspaces.ts';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export interface BuildOptions {
  extraOrigins?: string[];
  logger?: boolean;
}

export async function buildApp(workspaces: Workspaces, opts: BuildOptions = {}): Promise<FastifyInstance> {
  // Always the active profile: routes read through it on every request.
  const ctx = workspaces.ctx;
  const app = Fastify({
    logger:
      opts.logger === false
        ? false
        : {
            level: ctx.config.logLevel,
            redact: ['req.headers.cookie', 'req.headers.authorization'],
            serializers: {
              req: (req) => ({ method: req.method, url: req.url.split('?')[0] }),
            },
          },
    // No per-request log lines: URLs and timings only matter when something fails.
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: false,
    // Generated ids, never echo user-controlled request ids.
    requestIdHeader: false,
  });

  registerSecurity(app, { port: ctx.config.port, extraOrigins: opts.extraOrigins ?? [] });

  app.setErrorHandler((err: FastifyError | AppError, req, reply) => {
    if (err instanceof AppError) {
      if (err.status >= 500) req.log.warn({ code: err.code }, 'request failed');
      return reply.code(err.status).send(err.toBody());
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
      error: { code: 'INTERNAL', message: 'Something went wrong on our side.', action: 'Try again. If it keeps happening, restart Perfect Suit.' },
    });
  });

  await app.register(multipart, {
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 4, parts: 6, fieldSize: 1024 },
  });

  registerWorkspaceRoutes(app, workspaces);
  registerSystemRoutes(app, ctx, workspaces);
  registerProfileRoutes(app, ctx);
  registerFittingRoutes(app, ctx);
  registerApplicationRoutes(app, ctx);
  registerOperationRoutes(app, ctx);

  const dist = ctx.config.webDistDir;
  const hasWeb = dist !== null && existsSync(join(dist, 'index.html'));
  if (hasWeb) {
    // Resolve files per request (not a startup snapshot), so a rebuild while running is picked up.
    await app.register(fastifyStatic, {
      root: dist,
      wildcard: true,
      index: ['index.html'],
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
