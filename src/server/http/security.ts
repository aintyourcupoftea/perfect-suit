import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

export const CLIENT_HEADER = 'x-perfect-suit';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface SecurityOptions {
  port: number;
  /** Extra trusted origins, e.g. the Vite dev server during development. */
  extraOrigins: string[];
}

export function allowedHosts(port: number): Set<string> {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
}

export function allowedOrigins(port: number, extra: string[]): Set<string> {
  return new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://[::1]:${port}`, ...extra]);
}

function reject(reply: FastifyReply, status: number, code: string, message: string): FastifyReply {
  return reply.code(status).header('content-type', 'application/json; charset=utf-8').send({ error: { code, message, action: null } });
}

/**
 * Request guards for a loopback-only, single-user server:
 *  1. Host allowlist — defeats DNS-rebinding (a hostile domain resolving to 127.0.0.1).
 *  2. State-changing API calls must come from our own origin (Origin header),
 *     must not be cross-site (Sec-Fetch-Site), and must carry a custom header,
 *     which forces a CORS preflight that this server never approves.
 *  3. Cross-site GETs to the API (e.g. download links planted on other sites) are refused.
 */
export function registerSecurity(app: FastifyInstance, opts: SecurityOptions): void {
  const hosts = allowedHosts(opts.port);
  for (const origin of opts.extraOrigins) {
    try {
      hosts.add(new URL(origin).host);
    } catch {
      /* ignore malformed dev origin */
    }
  }
  const origins = allowedOrigins(opts.port, opts.extraOrigins);

  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const host = (req.headers.host ?? '').toLowerCase();
    if (!hosts.has(host)) {
      return reject(reply, 421, 'BAD_HOST', 'This server only answers requests addressed to 127.0.0.1 or localhost.');
    }
    const isApi = req.url.startsWith('/api/');
    if (!isApi) return;
    const site = req.headers['sec-fetch-site'];
    if (site === 'cross-site' || site === 'same-site') {
      return reject(reply, 403, 'CROSS_SITE', 'Cross-site requests are not allowed.');
    }
    if (SAFE_METHODS.has(req.method)) return;
    const origin = req.headers.origin;
    if (!origin || !origins.has(origin)) {
      return reject(reply, 403, 'BAD_ORIGIN', 'Requests must come from the Perfect Suit app.');
    }
    if (req.headers[CLIENT_HEADER] !== '1') {
      return reject(reply, 403, 'MISSING_CLIENT_HEADER', 'Requests must come from the Perfect Suit app.');
    }
  });

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    reply.header('cross-origin-opener-policy', 'same-origin');
    reply.header('cross-origin-resource-policy', 'same-origin');
    reply.header('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    reply.header(
      'content-security-policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self' data:",
        "connect-src 'self'",
        "frame-src 'self' blob:",
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join('; '),
    );
    if (req.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
    return payload;
  });
}
