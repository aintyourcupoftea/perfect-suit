import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { AppError } from '../../errors.ts';
import { listActivity } from '../../services/activity.ts';
import { parseInput } from '../validate.ts';

const IdParam = z.object({ id: z.string().uuid() });

export function registerOperationRoutes(app: FastifyInstance): void {
  app.get('/api/operations', async (req) => req.ctx.operations.listActive());

  // Work in progress and what finished lately, each named after its job, suit or resume.
  app.get('/api/activity', async (req) => listActivity({ db: req.ctx.db, operations: req.ctx.operations }));

  app.get('/api/operations/:id', async (req) => {
    const { id } = parseInput(IdParam, req.params);
    const op = req.ctx.operations.get(id);
    if (!op) throw new AppError('NOT_FOUND', 'Operation not found.', { status: 404 });
    return op;
  });

  app.post('/api/operations/:id/cancel', async (req) => {
    const { id } = parseInput(IdParam, req.params);
    return req.ctx.operations.cancel(id);
  });
}
