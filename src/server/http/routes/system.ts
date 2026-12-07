import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { APP_VERSION, displayPath } from '../../config.ts';
import type { AppContext } from '../../context.ts';
import { AppError } from '../../errors.ts';
import { SettingsPatchSchema, PRIVACY_NOTICE_VERSION } from '../../services/settings.ts';
import type { Workspaces } from '../../workspaces.ts';
import { parseInput } from '../validate.ts';

const SelfTestSchema = z.object({ status: z.literal('ready'), note: z.string().max(200) });

export function registerSystemRoutes(app: FastifyInstance, ctx: AppContext, workspaces: Workspaces): void {
  // Liveness only: no versions of dependencies, paths or account details.
  app.get('/api/health', async () => ({ ok: true, app: 'perfect-suit', version: APP_VERSION }));

  app.get('/api/system/status', async () => {
    const ai = await ctx.ai.status();
    const settings = ctx.settings.get();
    return {
      version: APP_VERSION,
      // So the interface can say "Finder" or "File Explorer".
      platform: process.platform,
      ai,
      privacy: {
        acknowledged: ctx.settings.privacyAcknowledged(),
        acknowledgedAt: settings.privacyAcknowledgedAt,
        noticeVersion: PRIVACY_NOTICE_VERSION,
      },
      storage: { dataDir: displayPath(workspaces.dataDir), profileDir: displayPath(ctx.paths.root) },
      workspace: { ...workspaces.active(), count: workspaces.list().length },
      profile: ctx.profiles.summary(),
      activeOperations: ctx.operations.listActive(),
    };
  });

  app.post('/api/system/ai/check', async () => ctx.ai.status({ refresh: true }));

  app.post('/api/system/ai/self-test', async () => {
    const settings = ctx.settings.get();
    const res = await ctx.ai.generate({
      task: 'self-test',
      system: 'You are a connectivity check for a local application. Answer only through the structured output.',
      prompt: 'Confirm you are reachable: set status to "ready" and add a five-word note about tailoring suits.',
      schema: SelfTestSchema,
      model: settings.model,
      effort: 'low',
      timeoutMs: 90_000,
    });
    return { ok: true, model: res.meta.model, durationMs: res.meta.durationMs, note: res.data.note };
  });

  app.get('/api/settings', async () => ctx.settings.get());

  app.patch('/api/settings', async (req) => {
    const patch = parseInput(SettingsPatchSchema, req.body);
    const next = ctx.settings.update(patch);
    if (patch.allowPaidUsage !== undefined) await ctx.ai.status({ refresh: true });
    // Stored summaries must reflect the new limit (applications keep the threshold they were made with).
    if (patch.gapThreshold !== undefined) ctx.fittings.rescoreAll();
    return next;
  });

  app.post('/api/privacy/acknowledge', async () => ctx.settings.acknowledgePrivacy());

  app.get('/api/system/diagnostics', async () => ctx.diagnostics());

  app.delete('/api/data', async (req) => {
    const body = parseInput(z.object({ confirm: z.literal('DELETE ALL MY DATA') }), req.body);
    if (ctx.operations.listActive().length > 0) {
      throw new AppError('BUSY', 'Wait for running operations to finish (or cancel them) before deleting your data.', { status: 409 });
    }
    void body;
    ctx.deleteAllData();
    workspaces.forgetName();
    return { ok: true };
  });
}
