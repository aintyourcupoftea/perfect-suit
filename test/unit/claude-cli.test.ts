import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ClaudeCliProvider } from '../../src/server/ai/claude-cli.ts';
import { AiError } from '../../src/server/ai/errors.ts';
import { createFakeClaude } from '../helpers/fake-claude.ts';

const Schema = z.object({ status: z.literal('ready'), note: z.string() });

function provider(scenario: string, fake: ReturnType<typeof createFakeClaude>, opts: { allowPaid?: boolean; extra?: Record<string, string>; maxConcurrent?: number } = {}) {
  const sandbox = mkdtempSync(join(tmpdir(), 'sandbox-'));
  return {
    sandbox,
    p: new ClaudeCliProvider({
      binaryPath: fake.binary,
      sandboxDir: sandbox,
      maxConcurrent: opts.maxConcurrent,
      allowPaidUsage: () => opts.allowPaid ?? false,
      extraEnv: { FAKE_CLAUDE_SCENARIO: scenario, FAKE_CLAUDE_RECORD: fake.record, ...(opts.extra ?? {}) },
    }),
  };
}

const request = (extra: Partial<Parameters<ClaudeCliProvider['generate']>[0]> = {}) => ({
  task: 'self-test' as const,
  system: 'SYSTEM PROMPT TEXT',
  prompt: 'USER DATA THAT MUST ONLY TRAVEL ON STDIN',
  schema: Schema,
  model: 'sonnet' as const,
  effort: 'low' as const,
  timeoutMs: 20_000,
  ...extra,
});

async function expectAiError(promise: Promise<unknown>, code: string): Promise<AiError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).code).toBe(code);
    return err as AiError;
  }
  throw new Error(`expected ${code}`);
}

function records(fake: ReturnType<typeof createFakeClaude>): Array<{ args?: string[]; env?: Record<string, string>; cwd?: string; stdinHead?: string; signal?: string; mark?: 'began' | 'ended'; pid?: number; at?: number }> {
  return existsSync(fake.record) ? readFileSync(fake.record, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)) : [];
}

describe('ClaudeCliProvider (against a fake claude binary)', () => {
  let fake: ReturnType<typeof createFakeClaude>;
  beforeEach(() => {
    fake = createFakeClaude();
  });
  afterEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
  });

  it('reports a signed-in subscription as ready', async () => {
    const { p } = provider('ok', fake);
    const s = await p.status({ refresh: true });
    expect(s).toMatchObject({ installed: true, version: '2.1.306', loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro', paidUsage: false, ready: true });
  });

  it('runs a locked-down print-mode call and validates the structured output', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-should-never-reach-the-child';
    const { p, sandbox } = provider('ok', fake);
    const res = await p.generate(request());
    expect(res.data).toEqual({ status: 'ready', note: 'five words about tailoring suits' });
    expect(res.meta.attempts).toBe(1);
    const call = records(fake).find((r) => r.args?.includes('--print'))!;
    for (const flag of ['--safe-mode', '--restricted', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']) expect(call.args).toContain(flag);
    expect(call.args![call.args!.indexOf('--tools') + 1]).toBe('');
    expect(call.args![call.args!.indexOf('--setting-sources') + 1]).toBe('');
    expect(call.args![call.args!.indexOf('--permission-mode') + 1]).toBe('dontAsk');
    expect(call.args![call.args!.indexOf('--output-format') + 1]).toBe('json');
    expect(JSON.parse(call.args![call.args!.indexOf('--json-schema') + 1]!).required).toEqual(['status', 'note']);
    // User content travels on stdin only, never on the command line.
    expect(call.args!.join(' ')).not.toContain('USER DATA');
    expect(call.stdinHead).toContain('USER DATA THAT MUST ONLY TRAVEL ON STDIN');
    // Allowlisted environment: no API key, no parent Claude Code session variables.
    expect(call.env!.ANTHROPIC_API_KEY).toBeUndefined();
    expect(Object.keys(call.env!).filter((k) => k.startsWith('CLAUDECODE') || k === 'CLAUDE_CODE_SESSION_ID')).toEqual([]);
    expect(call.env!.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe('1');
    expect(realpathSync(call.cwd!)).toBe(realpathSync(sandbox));
  });

  it('maps "Not logged in" to an authentication error with a recovery action', async () => {
    const { p } = provider('not-logged-in', fake);
    const s = await p.status({ refresh: true });
    expect(s.ready).toBe(false);
    expect(s.problems[0]!.code).toBe('AI_NOT_AUTHENTICATED');
    const err = await expectAiError(p.generate(request()), 'AI_NOT_AUTHENTICATED');
    expect(err.action).toMatch(/\/login/);
  });

  it('refuses per-token billing unless explicitly allowed', async () => {
    const blocked = provider('api-key', fake);
    const s = await blocked.p.status({ refresh: true });
    expect(s).toMatchObject({ loggedIn: true, paidUsage: true, ready: false });
    await expectAiError(blocked.p.generate(request()), 'AI_PAID_AUTH_BLOCKED');
    const allowed = provider('api-key', fake, { allowPaid: true });
    expect((await allowed.p.status({ refresh: true })).ready).toBe(true);
  });

  it('classifies a usage limit and keeps the reset time', async () => {
    const { p } = provider('usage-limit', fake);
    const err = await expectAiError(p.generate(request()), 'AI_USAGE_LIMIT');
    expect(err.message).toMatch(/7pm/);
    expect(err.retryable).toBe(true);
  });

  it('treats unparseable output, refusals and exhausted retries as failures', async () => {
    await expectAiError(provider('bad-json', fake).p.generate(request()), 'AI_FAILED');
    await expectAiError(provider('no-structured', fake).p.generate(request()), 'AI_BAD_OUTPUT');
    await expectAiError(provider('retries-exhausted', fake).p.generate(request()), 'AI_BAD_OUTPUT');
    await expectAiError(provider('crash', fake).p.generate(request()), 'AI_FAILED');
  });

  it('retries once with validation feedback when output fails the schema', async () => {
    const counter = join(fake.dir, 'counter');
    const { p } = provider('invalid-then-ok', fake, { extra: { FAKE_CLAUDE_COUNTER: counter } });
    const res = await p.generate(request());
    expect((res.data as { note: string }).note).toBe('fixed on the second attempt');
    expect(res.meta.attempts).toBe(2);
    const prints = records(fake).filter((r) => r.args?.includes('--print'));
    expect(prints).toHaveLength(2);
  });

  it('kills a hung process on timeout (SIGINT first, then escalation)', async () => {
    const { p } = provider('hang', fake);
    const started = Date.now();
    await expectAiError(p.generate(request({ timeoutMs: 400 })), 'AI_TIMEOUT');
    expect(Date.now() - started).toBeLessThan(9000);
    // Windows has no SIGINT for other processes: there every kill is immediate.
    if (process.platform !== 'win32') expect(records(fake).some((r) => r.signal === 'SIGINT')).toBe(true);
  });

  it('cancels a running call when the operation is aborted', async () => {
    const { p } = provider('hang', fake);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 300);
    await expectAiError(p.generate(request({ signal: controller.signal, timeoutMs: 30_000 })), 'AI_CANCELLED');
  });

  /** The most fake Claude processes that were alive at the same moment. */
  const mostAtOnce = (): number => {
    const marks = records(fake).filter((r) => r.mark).sort((a, b) => a.at! - b.at! || (a.mark === 'ended' ? -1 : 1));
    let alive = 0;
    let peak = 0;
    for (const m of marks) peak = Math.max(peak, (alive += m.mark === 'began' ? 1 : -1));
    return peak;
  };

  it('runs several calls at the same time, up to its limit', async () => {
    const { p } = provider('slow', fake, { maxConcurrent: 3, extra: { FAKE_CLAUDE_DELAY: '700' } });
    const results = await Promise.all(Array.from({ length: 5 }, () => p.generate(request())));
    expect(results.map((r) => (r.data as { note: string }).note)).toEqual(Array(5).fill('took a moment'));
    expect(records(fake).filter((r) => r.mark === 'ended')).toHaveLength(5);
    expect(mostAtOnce()).toBe(3);
    // Five calls starting together ask Claude Code for its sign-in state once, not five times.
    expect(records(fake).filter((r) => r.args?.[0] === '--version')).toHaveLength(1);
    expect(records(fake).filter((r) => r.args?.[0] === 'auth')).toHaveLength(1);
  });

  it('runs one call at a time unless told otherwise', async () => {
    const { p } = provider('slow', fake, { extra: { FAKE_CLAUDE_DELAY: '150' } });
    await Promise.all(Array.from({ length: 3 }, () => p.generate(request())));
    expect(mostAtOnce()).toBe(1);
  });

  it('cancels a call that is still waiting for its turn, without starting it', async () => {
    const { p } = provider('slow', fake, { maxConcurrent: 1 });
    const controller = new AbortController();
    const first = p.generate(request());
    const second = p.generate(request({ signal: controller.signal }));
    setTimeout(() => controller.abort(), 100);
    await expectAiError(second, 'AI_CANCELLED');
    await first;
    expect(records(fake).filter((r) => r.mark === 'began')).toHaveLength(1);
  });

  it('reports a missing binary as not installed', async () => {
    const p = new ClaudeCliProvider({ binaryPath: null, sandboxDir: tmpdir(), allowPaidUsage: () => false });
    expect((await p.status({ refresh: true })).problems[0]!.code).toBe('AI_NOT_INSTALLED');
    await expectAiError(p.generate(request()), 'AI_NOT_INSTALLED');
  });

  it('refuses oversized input before spawning anything', async () => {
    const { p } = provider('ok', fake);
    writeFileSync(fake.record, '');
    await expectAiError(p.generate(request({ prompt: 'x'.repeat(700_000) })), 'AI_INPUT_TOO_LARGE');
    expect(records(fake).filter((r) => r.args?.includes('--print'))).toHaveLength(0);
  });
});
