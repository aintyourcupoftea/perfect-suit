import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../../context.ts';
import { AppError } from '../../errors.ts';
import { parseInput } from '../validate.ts';

const IdParam = z.object({ id: z.string().uuid() });

export function registerOperationRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/operations', async () => ctx.operations.listActive());

  app.get('/api/operations/:id', async (req) => {
    const { id } = parseInput(IdParam, req.params);
    const op = ctx.operations.get(id);
    if (!op) throw new AppError('NOT_FOUND', 'Operation not found.', { status: 404 });
    return op;
  });

  app.post('/api/operations/:id/cancel', async (req) => {
    const { id } = parseInput(IdParam, req.params);
    return ctx.operations.cancel(id);
  });
}
