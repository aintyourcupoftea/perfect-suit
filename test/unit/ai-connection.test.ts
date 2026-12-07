import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AiConnectionStore, ConnectionPatchSchema, SwitchableProvider } from '../../src/server/ai/connection.ts';
import { ScriptedAi } from '../helpers/scripted-ai.ts';

const dir = (): string => mkdtempSync(join(tmpdir(), 'perfect-suit-conn-'));
const KEY = 'sk-ant-api03-local-test-key-WXYZ';

describe('local AI connection', () => {
  it('uses Claude Code unless the API is chosen, even when an API key is in the environment', () => {
    const store = new AiConnectionStore(dir(), { ANTHROPIC_API_KEY: KEY } as NodeJS.ProcessEnv);
    expect(store.provider).toBe('claude-code');
    expect(store.view()).toMatchObject({ provider: 'claude-code', hasKey: true, keySource: 'environment', keyHint: 'WXYZ' });
    expect(new AiConnectionStore(dir(), { PERFECT_SUIT_AI_PROVIDER: 'anthropic-api' } as NodeJS.ProcessEnv).provider).toBe('anthropic-api');
  });

  it('stores the key owner-only and never shows more than its last four characters', () => {
    const d = dir();
    const store = new AiConnectionStore(d, {} as NodeJS.ProcessEnv);
    const view = store.update({ provider: 'anthropic-api', apiKey: KEY });
    expect(JSON.stringify(view)).not.toContain(KEY.slice(0, -4));
    expect(view).toEqual({ provider: 'anthropic-api', hasKey: true, keyHint: 'WXYZ', keySource: 'settings', baseUrl: null });
    const file = join(d, 'ai-connection.json');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, 'utf8')).apiKey).toBe(KEY);
    // A restart reads it back; removing the key falls back to the environment.
    const again = new AiConnectionStore(d, {} as NodeJS.ProcessEnv);
    expect(again.provider).toBe('anthropic-api');
    expect(again.apiKey()).toBe(KEY);
    expect(again.update({ apiKey: null }).hasKey).toBe(false);
  });

  it('accepts https gateways, and plain http only on this computer', () => {
    const store = new AiConnectionStore(dir(), {} as NodeJS.ProcessEnv);
    expect(store.update({ baseUrl: 'https://gateway.example.com' }).baseUrl).toBe('https://gateway.example.com');
    expect(store.update({ baseUrl: 'http://127.0.0.1:4000' }).baseUrl).toBe('http://127.0.0.1:4000');
    expect(() => store.update({ baseUrl: 'http://gateway.example.com' })).toThrow(/https/);
    expect(ConnectionPatchSchema.safeParse({ apiKey: 'has spaces in it' }).success).toBe(false);
    expect(ConnectionPatchSchema.safeParse({ provider: 'openai' }).success).toBe(false);
  });

  it('sends each call to the connection chosen at that moment', async () => {
    const cli = new ScriptedAi();
    const api = new ScriptedAi();
    let choice: 'claude-code' | 'anthropic-api' = 'claude-code';
    const p = new SwitchableProvider({ 'claude-code': cli, 'anthropic-api': api }, () => choice);
    const req = { task: 'job.extract' as const, system: 's', prompt: 'p', schema: (await import('../../src/shared/job.ts')).JobExtractionSchema, model: 'sonnet' as const, effort: 'low' as const, timeoutMs: 1000 };
    await p.generate(req);
    choice = 'anthropic-api';
    await p.generate(req);
    expect(cli.calls).toHaveLength(1);
    expect(api.calls).toHaveLength(1);
  });
});
