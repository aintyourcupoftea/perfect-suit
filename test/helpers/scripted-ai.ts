import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AiError, type AiErrorCode } from '../../src/server/ai/errors.ts';
import type { AiProvider, AiTask, ProviderStatus, StructuredRequest, StructuredResponse } from '../../src/server/ai/types.ts';

const here = dirname(fileURLToPath(import.meta.url));
export const aiFixture = (name: string): unknown => JSON.parse(readFileSync(join(here, '..', 'fixtures', 'ai', `${name}.json`), 'utf8'));

const DEFAULTS: Partial<Record<AiTask, string>> = {
  'profile.extract': 'profile-extract',
  'profile.insights': 'profile-insights',
  'job.extract': 'job-extract',
  'job.match': 'job-match',
  'suit.generate': 'suit-generate',
  'suit.audit': 'suit-audit',
  'suit.screen': 'suit-screen',
  'suit.strengthen': 'suit-strengthen',
};

/**
 * In-memory AI provider for workflow tests: answers each task from a fixture
 * (real outputs captured from Claude) or an override, and records every
 * request so tests can assert on what would have been sent.
 */
export class ScriptedAi implements AiProvider {
  readonly id = 'scripted';
  readonly label = 'Scripted test provider';
  readonly calls: Array<{ task: AiTask; prompt: string; system: string }> = [];
  private overrides = new Map<AiTask, unknown | ((req: StructuredRequest<unknown>) => unknown)>();
  private failures = new Map<AiTask, AiErrorCode>();
  delayMs = 0;
  /** Who requests go to, for the privacy notice; tests change it to switch services. */
  service = 'anthropic';
  /** Calls being answered right now, and the most there have been at once. */
  inFlight = 0;
  peak = 0;

  serviceKey(): string {
    return this.service;
  }

  respond(task: AiTask, value: unknown | ((req: StructuredRequest<unknown>) => unknown)): this {
    this.overrides.set(task, value);
    return this;
  }

  fail(task: AiTask, code: AiErrorCode): this {
    this.failures.set(task, code);
    return this;
  }

  clearFailure(task: AiTask): this {
    this.failures.delete(task);
    return this;
  }

  async status(): Promise<ProviderStatus> {
    return {
      provider: this.id,
      label: this.label,
      installed: true,
      version: 'test',
      binary: null,
      loggedIn: true,
      authMethod: 'claude.ai',
      subscriptionType: 'pro',
      paidUsage: false,
      ready: true,
      problems: [],
      checkedAt: new Date().toISOString(),
    };
  }

  async generate<T>(req: StructuredRequest<T>): Promise<StructuredResponse<T>> {
    this.calls.push({ task: req.task, prompt: req.prompt, system: req.system });
    if (this.delayMs) {
      this.peak = Math.max(this.peak, ++this.inFlight);
      try {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, this.delayMs);
          req.signal?.addEventListener('abort', () => {
            clearTimeout(t);
            reject(new AiError('AI_CANCELLED'));
          });
        });
      } finally {
        this.inFlight--;
      }
    }
    const failure = this.failures.get(req.task);
    if (failure) throw new AiError(failure);
    const override = this.overrides.get(req.task);
    const raw = override === undefined ? aiFixture(DEFAULTS[req.task] ?? '') : typeof override === 'function' ? (override as (r: StructuredRequest<unknown>) => unknown)(req as StructuredRequest<unknown>) : override;
    const parsed = req.schema.safeParse(raw);
    if (!parsed.success) throw new AiError('AI_BAD_OUTPUT', { details: parsed.error.issues.slice(0, 3) });
    return { data: parsed.data, meta: { provider: this.id, model: 'scripted', durationMs: 1, outputTokens: 1, costEstimateUsd: 0, attempts: 1 } };
  }

  async shutdown(): Promise<void> {}
}
