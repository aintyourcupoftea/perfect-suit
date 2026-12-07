import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AnthropicApiProvider } from '../../src/server/ai/anthropic-api.ts';
import { PROFILE_EXTRACT_SYSTEM, profileExtractPrompt } from '../../src/server/profile/prompts.ts';
import { ProfileFactsSchema } from '../../src/shared/profile.ts';

/**
 * Real calls to the Claude API with your key. They are billed per token (a
 * few cents for this file), so they only run with PERFECT_SUIT_LIVE_API_TESTS=1
 * and a key: `ANTHROPIC_API_KEY=… npm run test:live:api`. The fake-API tests
 * prove the logic; only this file proves the API accepts what is sent — the
 * largest structured-output schema, adaptive thinking, prompt caching and
 * server-side fallbacks together.
 */
const key = process.env.PERFECT_SUIT_ANTHROPIC_API_KEY ?? process.env.ANTHROPIC_API_KEY ?? null;
const live = process.env.PERFECT_SUIT_LIVE_API_TESTS === '1' && !!key;

describe.skipIf(!live)('live Claude API integration', () => {
  const warnings: string[] = [];
  const provider = new AnthropicApiProvider({
    apiKey: () => key,
    maxConcurrent: 2,
    log: { warn: (m: string) => void warnings.push(m) },
  });

  it('accepts the key', async () => {
    const s = await provider.status({ refresh: true });
    expect(s.ready, s.problems.map((p) => p.message).join(' ')).toBe(true);
  }, 30_000);

  it('returns validated structured output', async () => {
    const res = await provider.generate({
      task: 'self-test',
      system: 'You are a connectivity check. Answer only through the structured output.',
      prompt: 'Return status "ready" and a five-word note about tailoring.',
      schema: z.object({ status: z.literal('ready'), note: z.string().min(1) }),
      model: 'haiku',
      effort: 'low',
      timeoutMs: 120_000,
    });
    expect(res.data.status).toBe('ready');
  }, 150_000);

  it('reads a whole resume into the largest schema on Sonnet, with fallbacks on', async () => {
    const resume = readFileSync(new URL('../fixtures/resume-jordan-reyes.txt', import.meta.url), 'utf8');
    const res = await provider
      .generate({
        task: 'profile.extract',
        system: PROFILE_EXTRACT_SYSTEM,
        prompt: profileExtractPrompt(resume),
        schema: ProfileFactsSchema,
        model: 'sonnet',
        effort: 'low',
        timeoutMs: 300_000,
      })
      .catch((err: unknown) => {
        throw new Error(`${(err as Error).message}\n${warnings.join('\n')}`);
      });
    expect(res.data.experience.length).toBeGreaterThan(0);
  }, 320_000);
});
