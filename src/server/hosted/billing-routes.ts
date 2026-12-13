import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PLAN_IDS } from '../../shared/plans.ts';
import { AppError } from '../errors.ts';
import { parseInput } from '../http/validate.ts';
import { WEBHOOK_PATH } from './billing.ts';
import type { HostedRuntime } from './runtime.ts';

const MINUTE = 60_000;

/** Plans, buying a pass, and the payment service's webhooks. Not registered when the server doesn't sell passes. */
export async function registerBillingRoutes(app: FastifyInstance, runtime: HostedRuntime): Promise<void> {
  const billing = runtime.billing;
  if (!billing.required) return;

  const limit = (key: string, max: number, windowMs: number): void => {
    const wait = runtime.limiter.hit(key, max, windowMs);
    if (wait > 0) {
      throw new AppError('RATE_LIMITED', 'Too many attempts. Please wait and try again.', {
        status: 429,
        action: `Try again in ${Math.max(1, Math.ceil(wait / 60))} minute(s).`,
        details: { retryAfterSeconds: wait },
      });
    }
  };

  app.get('/api/billing', async (req) => billing.view(req.account!));

  app.post('/api/billing/checkout', async (req) => {
    const account = req.account!;
    limit(`checkout:${account.id}`, 10, 10 * MINUTE);
    const { plan } = parseInput(z.object({ plan: z.enum(PLAN_IDS) }).strict(), req.body);
    return billing.checkout(account, plan);
  });

  // The page people return to from checkout asks until the payment is confirmed (a few times a minute).
  app.post('/api/billing/confirm', async (req) => {
    const account = req.account!;
    // The return page asks every few seconds for about two minutes: room for a reload or two.
    limit(`confirm:${account.id}`, 120, 10 * MINUTE);
    const { paymentId } = parseInput(z.object({ paymentId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/) }).strict(), req.body);
    return billing.confirmFor(account, paymentId);
  });

  // From Dodo Payments, not a browser: no session, and checked by its signature, which covers the exact bytes sent.
  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 512 * 1024 }, (_req, body, done) => done(null, body));
    scope.post(WEBHOOK_PATH, async (req, reply) => {
      const wait = runtime.limiter.hit(`webhook:${req.ip}`, 300, MINUTE);
      if (wait > 0) return reply.code(429).header('retry-after', String(wait)).send({ error: { code: 'RATE_LIMITED', message: 'Too many requests.', action: null } });
      const status = await billing.webhook(req.headers, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
      return reply.code(status).send(status < 300 ? { ok: true } : { error: { code: status === 404 ? 'NOT_FOUND' : 'BAD_SIGNATURE', message: status === 404 ? 'Not found.' : 'Refused.', action: null } });
    });
  });
}
