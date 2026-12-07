import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { OpenAiCompatibleProvider } from '../../src/server/ai/openai-compatible.ts';
import { PROFILE_EXTRACT_SYSTEM, profileExtractPrompt } from '../../src/server/profile/prompts.ts';
import { ProfileFactsSchema } from '../../src/shared/profile.ts';

/**
 * Real calls to an OpenAI-compatible service (OpenAI, OpenRouter, a local
 * Ollama…), which may bill per token. They run only with
 * PERFECT_SUIT_LIVE_API_TESTS=1 plus the service's address and model:
 *
 *   PERFECT_SUIT_AI_BASE_URL=https://openrouter.ai/api/v1 PERFECT_SUIT_AI_MODEL=… \
 *   PERFECT_SUIT_AI_API_KEY=… npm run test:live:api
 *
 * They prove the service accepts the requests (or that the app finds a
 * shape it does accept) and that its model can fill the largest schema.
 */
const base = process.env.PERFECT_SUIT_AI_BASE_URL ?? null;
const model = process.env.PERFECT_SUIT_AI_MODEL ?? null;
const live = process.env.PERFECT_SUIT_LIVE_API_TESTS === '1' && !!base && !!model;

describe.skipIf(!live)('live OpenAI-compatible integration', () => {
  const warnings: string[] = [];
  const provider = new OpenAiCompatibleProvider({
    apiKey: () => process.env.PERFECT_SUIT_AI_API_KEY ?? null,
    baseUrl: () => base,
    models: () => ({ sonnet: model }),
    reasoningEffort: () => process.env.PERFECT_SUIT_AI_REASONING_EFFORT === '1',
    maxConcurrent: 2,
    log: { warn: (m: string) => void warnings.push(m) },
  });

  it('accepts the address and key', async () => {
    const s = await provider.status({ refresh: true });
    expect(s.ready, s.problems.map((p) => p.message).join(' ')).toBe(true);
  }, 30_000);

  it('returns validated structured output', async () => {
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
    if (warnings.length) console.info(warnings.join('\n'));
  }, 150_000);

  it('reads a whole resume into the largest schema', async () => {
    const resume = readFileSync(new URL('../fixtures/resume-jordan-reyes.txt', import.meta.url), 'utf8');
    const res = await provider
      .generate({ task: 'profile.extract', system: PROFILE_EXTRACT_SYSTEM, prompt: profileExtractPrompt(resume), schema: ProfileFactsSchema, model: 'sonnet', effort: 'low', timeoutMs: 300_000 })
      .catch((err: unknown) => {
        throw new Error(`${(err as Error).message}\n${warnings.join('\n')}`);
      });
    expect(res.data.experience.length).toBeGreaterThan(0);
  }, 320_000);
});
