import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../errors.ts';
import type { Workspaces } from '../../workspaces.ts';
import { parseInput } from '../validate.ts';

/** The profile a window last saw; sent with every request from the app. */
export const PROFILE_HEADER = 'x-perfect-suit-profile';

const IdParam = z.object({ id: z.string().uuid() });
const NameBody = z.object({ name: z.string().max(200) });

export function registerWorkspaceRoutes(app: FastifyInstance, workspaces: Workspaces): void {
  // A window still showing another profile (switched in a second tab) must not read or change this one.
  app.addHook('onRequest', async (req, reply) => {
    const seen = req.headers[PROFILE_HEADER];
    if (typeof seen !== 'string' || seen === workspaces.activeId) return;
    const path = req.url.split('?')[0] ?? '';
    if (!path.startsWith('/api/') || path.startsWith('/api/workspaces') || path === '/api/system/status' || path === '/api/health') return;
    const err = new AppError('PROFILE_CHANGED', 'You switched to another profile in a different window.', { status: 409, action: 'This page will reload with that profile.' });
    return reply.code(409).send(err.toBody());
  });

  app.get('/api/workspaces', async () => ({ activeId: workspaces.activeId, workspaces: workspaces.list() }));

  app.post('/api/workspaces', async (req) => {
    const body = parseInput(NameBody.extend({ activate: z.boolean().optional() }), req.body);
    if (body.activate) workspaces.assertCanSwitch();
    const created = workspaces.create(body.name);
    return body.activate ? workspaces.activate(created.id) : created;
  });

  app.patch('/api/workspaces/:id', async (req) => {
    const { id } = parseInput(IdParam, req.params);
    return workspaces.rename(id, parseInput(NameBody, req.body).name);
  });

  app.post('/api/workspaces/:id/activate', async (req) => {
    const { id } = parseInput(IdParam, req.params);
    return workspaces.activate(id);
  });

  app.delete('/api/workspaces/:id', async (req) => {
    const { id } = parseInput(IdParam, req.params);
    parseInput(z.object({ confirm: z.literal('DELETE PROFILE') }), req.body);
    workspaces.remove(id);
    return { ok: true };
  });
}
