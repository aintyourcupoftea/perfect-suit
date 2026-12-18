import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ConnectionPatchSchema } from '../../ai/connection.ts';
import { APP_VERSION, displayPath } from '../../config.ts';
import { AppError } from '../../errors.ts';
import { SettingsPatchSchema, PRIVACY_NOTICE_VERSION } from '../../services/settings.ts';
import type { AppHost } from '../app.ts';
import { parseInput } from '../validate.ts';
import { PROVIDER_NAMES } from '../../hosted/oauth.ts';

const SelfTestSchema = z.object({ status: z.literal('ready'), note: z.string().max(200) });

/** Hosted people never choose per-token billing: the operator pays, and Claude Code isn't used. */
const HostedSettingsPatchSchema = SettingsPatchSchema.omit({ allowPaidUsage: true });

export function registerSystemRoutes(app: FastifyInstance, host: AppHost): void {
  // Liveness only: no versions of dependencies, paths or account details.
  app.get('/api/health', async () => ({ ok: true, app: 'perfect-suit', version: APP_VERSION }));

  app.get('/api/system/status', async (req) => {
    const ai = await req.ctx.ai.status();
    const settings = req.ctx.settings.get();
    const privacy = {
      acknowledged: req.ctx.settings.privacyAcknowledged(),
      acknowledgedAt: settings.privacyAcknowledgedAt,
      noticeVersion: PRIVACY_NOTICE_VERSION,
    };
    if (host.mode === 'hosted') {
      // Nothing about the server itself: no paths, platform, binaries or how its AI account signs in.
      const account = req.account!;
      return {
        version: APP_VERSION,
        mode: 'hosted' as const,
        platform: 'web',
        ai,
        privacy,
        storage: null,
        workspace: { id: account.id, name: account.email, active: true, createdAt: account.createdAt, count: 1 },
        account: {
          email: account.email,
          aiCallsToday: host.runtime.accounts.aiCallsToday(account.id),
          dailyAiCalls: host.runtime.hosted.dailyAiCalls,
          pass: host.runtime.billing.state(account.id),
          // How this person signs in: a password, and the providers connected or available to connect.
          signIn: {
            password: account.hasPassword,
            connected: host.runtime.accounts.identities(account.id).map((i) => ({ provider: i.provider, email: i.email })),
            available: host.runtime.oauth.providers().map((id) => ({ id, name: PROVIDER_NAMES[id] })),
          },
        },
        profile: req.ctx.profiles.summary(),
        activeOperations: req.ctx.operations.listActive(),
      };
    }
    const workspaces = host.workspaces;
    return {
      version: APP_VERSION,
      mode: 'local' as const,
      // So the interface can say "Finder" or "File Explorer".
      platform: process.platform,
      ai,
      privacy,
      storage: { dataDir: displayPath(workspaces.dataDir), profileDir: displayPath(req.ctx.paths.root) },
      workspace: { ...workspaces.active(), count: workspaces.list().length },
      account: null,
      profile: req.ctx.profiles.summary(),
      activeOperations: req.ctx.operations.listActive(),
    };
  });

  app.get('/api/settings', async (req) => req.ctx.settings.get());

  app.patch('/api/settings', async (req) => {
    const patch = parseInput(host.mode === 'hosted' ? HostedSettingsPatchSchema : SettingsPatchSchema, req.body);
    const next = req.ctx.settings.update(patch);
    if ('allowPaidUsage' in patch && patch.allowPaidUsage !== undefined) await req.ctx.ai.status({ refresh: true });
    // Stored summaries must reflect the new limit (applications keep the threshold they were made with).
    if (patch.gapThreshold !== undefined) req.ctx.fittings.rescoreAll();
    return next;
  });

  app.post('/api/privacy/acknowledge', async (req) => req.ctx.settings.acknowledgePrivacy());

  app.delete('/api/data', async (req) => {
    const body = parseInput(z.object({ confirm: z.literal('DELETE ALL MY DATA') }), req.body);
    if (req.ctx.operations.listActive().length > 0) {
      throw new AppError('BUSY', 'Wait for running operations to finish (or cancel them) before deleting your data.', { status: 409 });
    }
    void body;
    req.ctx.deleteAllData();
    if (host.mode === 'local') host.workspaces.forgetName();
    return { ok: true };
  });

  if (host.mode !== 'local') return;
  const workspaces = host.workspaces;

  // ---- local only: the AI connection on this computer, and diagnostics ----

  app.post('/api/system/ai/check', async (req) => req.ctx.ai.status({ refresh: true }));

  app.post('/api/system/ai/self-test', async (req) => {
    const settings = req.ctx.settings.get();
    const res = await req.ctx.ai.generate({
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

  // Claude Code, the Claude API, or an OpenAI-compatible service. Keys go in, never out: the view carries only its last four characters.
  app.get('/api/system/ai/connection', async () => {
    if (!workspaces.connection) throw new AppError('NOT_AVAILABLE', 'The AI connection is fixed in this setup.', { status: 404 });
    return workspaces.connection.view();
  });

  app.put('/api/system/ai/connection', async (req) => {
    if (!workspaces.connection) throw new AppError('NOT_AVAILABLE', 'The AI connection is fixed in this setup.', { status: 404 });
    if (req.ctx.operations.listActive().length > 0) {
      throw new AppError('BUSY', 'Wait for the work in progress to finish before changing the AI connection.', { status: 409 });
    }
    const view = workspaces.connection.update(parseInput(ConnectionPatchSchema, req.body));
    const status = await req.ctx.ai.status({ refresh: true });
    return { connection: view, status };
  });

  // The OpenAI-compatible service's model names, to choose from in Settings.
  app.get('/api/system/ai/models', async () => {
    if (!workspaces.openaiCompatible) throw new AppError('NOT_AVAILABLE', 'The AI connection is fixed in this setup.', { status: 404 });
    return { models: await workspaces.openaiCompatible.listModels() };
  });

  app.get('/api/system/diagnostics', async (req) => req.ctx.diagnostics());
}
