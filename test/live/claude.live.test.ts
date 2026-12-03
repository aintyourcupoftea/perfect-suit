import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { JobExtractionSchema } from '../../src/shared/job.ts';
import { ClaudeCliProvider } from '../../src/server/ai/claude-cli.ts';
import { locateClaude } from '../../src/server/ai/locate.ts';
import { JOB_EXTRACT_SYSTEM, jobExtractPrompt } from '../../src/server/jobs/prompts.ts';
import { JOB_TEXT } from '../fixtures/build.ts';

/**
 * Real calls to the Claude Code installed on this machine, using your own
 * sign-in. They count toward your plan's usage, so they only run with
 * PERFECT_SUIT_LIVE_TESTS=1 (npm run test:live). Mocks elsewhere prove the
 * logic; only this file proves the integration works.
 */
const live = process.env.PERFECT_SUIT_LIVE_TESTS === '1';

describe.skipIf(!live)('live Claude Code integration', () => {
  const provider = new ClaudeCliProvider({
    binaryPath: locateClaude(process.env.PERFECT_SUIT_CLAUDE_PATH ?? null),
    sandboxDir: mkdtempSync(join(tmpdir(), 'ps-live-')),
    allowPaidUsage: () => false,
  });

  it('is installed and signed in with a subscription', async () => {
    const s = await provider.status({ refresh: true });
    expect(s.installed).toBe(true);
    expect(s.loggedIn).toBe(true);
    expect(s.paidUsage).toBe(false);
    expect(s.ready).toBe(true);
  });

  it('returns validated structured output from a locked-down call', async () => {
    const res = await provider.generate({
      task: 'self-test',
      system: 'You are a connectivity check. Answer only through the structured output.',
      prompt: 'Return status "ready" and a five-word note about tailoring.',
      schema: z.object({ status: z.literal('ready'), note: z.string().min(1) }),
      model: 'sonnet',
      effort: 'low',
      timeoutMs: 120_000,
    });
    expect(res.data.status).toBe('ready');
    expect(res.meta.model).toMatch(/claude/);
  }, 150_000);

  it('answers several calls at the same time', async () => {
    const several = new ClaudeCliProvider({
      binaryPath: locateClaude(process.env.PERFECT_SUIT_CLAUDE_PATH ?? null),
      sandboxDir: mkdtempSync(join(tmpdir(), 'ps-live-')),
      maxConcurrent: 3,
      allowPaidUsage: () => false,
    });
    const started = Date.now();
    const results = await Promise.all(
      ['tailoring', 'measuring', 'pressing'].map((word) =>
        several.generate({
          task: 'self-test',
          system: 'You are a connectivity check. Answer only through the structured output.',
          prompt: `Return status "ready" and a five-word note about ${word}.`,
          schema: z.object({ status: z.literal('ready'), note: z.string().min(1) }),
          model: 'haiku',
          effort: 'low',
          timeoutMs: 120_000,
        }),
      ),
    );
    const wall = Date.now() - started;
    expect(results.map((r) => r.data.status)).toEqual(['ready', 'ready', 'ready']);
    // Side by side, the three together take far less than the three added up.
    expect(wall).toBeLessThan(results.reduce((sum, r) => sum + r.meta.durationMs, 0) * 0.75);
  }, 150_000);

  it('extracts requirements from a real posting with the production prompt', async () => {
    const res = await provider.generate({
      task: 'job.extract',
      system: JOB_EXTRACT_SYSTEM,
      prompt: jobExtractPrompt(JOB_TEXT, { url: null, company: null, title: null }),
      schema: JobExtractionSchema,
      model: 'sonnet',
      effort: 'medium',
      timeoutMs: 240_000,
    });
    expect(res.data.company).toBe('Northstar Logistics');
    const auth = res.data.requirements.find((r) => /authori[sz]ed to work/i.test(r.text));
    expect(auth?.hardPrerequisite).toBe(true);
    expect(res.data.requirements.filter((r) => r.importance === 'preferred').length).toBeGreaterThanOrEqual(2);
    expect(res.data.requirements.find((r) => /rust/i.test(r.text))?.importance).not.toBe('required');
  }, 300_000);
});
