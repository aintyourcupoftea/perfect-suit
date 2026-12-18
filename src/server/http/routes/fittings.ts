import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ClarificationSubmitSchema } from '../../../shared/gap.ts';
import { SuitContentsSchema } from '../../../shared/tailoring.ts';

import { CreateFittingSchema, UpdateFittingSchema } from '../../jobs/fittings.ts';
import { retrieveJob } from '../../jobs/retrieval/service.ts';
import { parseInput } from '../validate.ts';
import { requirePrivacy } from './profile.ts';

const IdParam = z.object({ id: z.string().uuid() });

export function registerFittingRoutes(app: FastifyInstance): void {
  // Synchronous but bounded (20 s): retrieval needs no AI and is fast, and the
  // user reviews the result before anything is analysed.
  app.post('/api/jobs/retrieve', async (req) => {
    const { url } = parseInput(z.object({ url: z.string().min(4).max(2048) }), req.body);
    const controller = new AbortController();
    req.raw.on('close', () => {
      if (!req.raw.complete) controller.abort();
    });
    return retrieveJob(url, req.ctx.fetcher, controller.signal);
  });

  app.get('/api/fittings', async (req) => req.ctx.fittings.list());

  app.post('/api/fittings', async (req) => {
    requirePrivacy(req.ctx);
    const body = parseInput(CreateFittingSchema, req.body);
    return req.ctx.fittings.create(body);
  });

  app.get('/api/fittings/:id', async (req) => {
    const { id } = parseInput(IdParam, req.params);
    return req.ctx.fittings.view(id);
  });

  app.patch('/api/fittings/:id', async (req) => {
    const { id } = parseInput(IdParam, req.params);
    return req.ctx.fittings.update(id, parseInput(UpdateFittingSchema, req.body));
  });

  app.post('/api/fittings/:id/answers', async (req) => {
    const { id } = parseInput(IdParam, req.params);
    const body = parseInput(ClarificationSubmitSchema, req.body);
    return req.ctx.fittings.answer(id, body.answers);
  });

  app.post('/api/fittings/:id/rematch', async (req) => {
    requirePrivacy(req.ctx);
    const { id } = parseInput(IdParam, req.params);
    return { operation: req.ctx.fittings.rematch(id) };
  });

  app.post('/api/fittings/:id/retry', async (req) => {
    requirePrivacy(req.ctx);
    const { id } = parseInput(IdParam, req.params);
    return { operation: req.ctx.fittings.retryAnalysis(id) };
  });

  app.post('/api/fittings/:id/generate', async (req) => {
    requirePrivacy(req.ctx);
    const { id } = parseInput(IdParam, req.params);
    const body = parseInput(z.object({ contents: SuitContentsSchema.default('both') }).strict(), req.body ?? {});
    return { operation: req.ctx.tailoring.start(id, body.contents) };
  });

  app.delete('/api/fittings/:id', async (req) => {
    const { id } = parseInput(IdParam, req.params);
    req.ctx.fittings.delete(id);
    return { ok: true };
  });
}
