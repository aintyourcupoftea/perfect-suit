import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AiConnectionStore, ConnectionPatchSchema, SwitchableProvider } from '../../src/server/ai/connection.ts';
import { ScriptedAi } from '../helpers/scripted-ai.ts';

const dir = (): string => mkdtempSync(join(tmpdir(), 'perfect-suit-conn-'));
const KEY = 'sk-ant-api03-local-test-key-WXYZ';
const OKEY = 'sk-or-v1-local-test-key-ABCD';

describe('local AI connection', () => {
  it('uses Claude Code unless another connection is chosen, even when API keys are in the environment', () => {
    const store = new AiConnectionStore(dir(), { ANTHROPIC_API_KEY: KEY, PERFECT_SUIT_AI_API_KEY: OKEY } as NodeJS.ProcessEnv);
    expect(store.provider).toBe('claude-code');
    expect(store.view().anthropic).toMatchObject({ hasKey: true, keySource: 'environment', keyHint: 'WXYZ' });
    expect(store.view().openai).toMatchObject({ hasKey: true, keySource: 'environment', keyHint: 'ABCD' });
    expect(new AiConnectionStore(dir(), { PERFECT_SUIT_AI_PROVIDER: 'anthropic-api' } as NodeJS.ProcessEnv).provider).toBe('anthropic-api');
    expect(new AiConnectionStore(dir(), { PERFECT_SUIT_AI_PROVIDER: 'openai-compatible' } as NodeJS.ProcessEnv).provider).toBe('openai-compatible');
  });

  it('stores keys owner-only and never shows more than their last four characters', () => {
    const d = dir();
    const store = new AiConnectionStore(d, {} as NodeJS.ProcessEnv);
    store.update({ provider: 'anthropic-api', anthropic: { apiKey: KEY } });
    const view = store.update({ openai: { apiKey: OKEY, baseUrl: 'https://openrouter.ai/api/v1/', models: { balanced: 'openai/gpt-test' } } });
    expect(JSON.stringify(view)).not.toContain(KEY.slice(0, -4));
    expect(JSON.stringify(view)).not.toContain(OKEY.slice(0, -4));
    expect(view.anthropic).toEqual({ hasKey: true, keyHint: 'WXYZ', keySource: 'settings', baseUrl: null });
    expect(view.openai).toMatchObject({ hasKey: true, keyHint: 'ABCD', baseUrl: 'https://openrouter.ai/api/v1', service: 'OpenRouter', models: { balanced: 'openai/gpt-test', thorough: null, fast: null } });
    const file = join(d, 'ai-connection.json');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, 'utf8')).anthropic.apiKey).toBe(KEY);
    // A restart reads it back; each connection keeps its own settings; removing a key falls back to the environment.
    const again = new AiConnectionStore(d, {} as NodeJS.ProcessEnv);
    expect(again.provider).toBe('anthropic-api');
    expect(again.apiKey()).toBe(KEY);
    expect(again.openai.models()).toEqual({ sonnet: 'openai/gpt-test', opus: null, haiku: null });
    expect(again.update({ anthropic: { apiKey: null } }).anthropic.hasKey).toBe(false);
    expect(again.openai.apiKey()).toBe(OKEY);
  });

  it('reads the first version of the file', () => {
    const d = dir();
    writeFileSync(join(d, 'ai-connection.json'), JSON.stringify({ provider: 'anthropic-api', apiKey: KEY, baseUrl: null }));
    const store = new AiConnectionStore(d, {} as NodeJS.ProcessEnv);
    expect(store.provider).toBe('anthropic-api');
    expect(store.apiKey()).toBe(KEY);
  });

  it('accepts https services, and plain http only on this computer or its own network', () => {
    const store = new AiConnectionStore(dir(), {} as NodeJS.ProcessEnv);
    expect(store.update({ anthropic: { baseUrl: 'https://gateway.example.com' } }).anthropic.baseUrl).toBe('https://gateway.example.com');
    expect(store.update({ openai: { baseUrl: 'http://127.0.0.1:11434/v1' } }).openai).toMatchObject({ baseUrl: 'http://127.0.0.1:11434/v1', service: 'Ollama' });
    expect(store.update({ openai: { baseUrl: 'http://192.168.1.20:1234/v1' } }).openai.baseUrl).toBe('http://192.168.1.20:1234/v1');
    expect(() => store.update({ openai: { baseUrl: 'http://models.example.com/v1' } })).toThrow(/https/);
    expect(() => store.update({ openai: { baseUrl: 'https://user:pw@example.com/v1' } })).toThrow(/password/);
    expect(ConnectionPatchSchema.safeParse({ anthropic: { apiKey: 'has spaces in it' } }).success).toBe(false);
    expect(ConnectionPatchSchema.safeParse({ openai: { models: { balanced: 'two words' } } }).success).toBe(false);
    expect(ConnectionPatchSchema.safeParse({ provider: 'openai' }).success).toBe(false);
  });

  it('sends each call to the connection chosen at that moment', async () => {
    const cli = new ScriptedAi();
    const api = new ScriptedAi();
    const other = new ScriptedAi();
    let choice: 'claude-code' | 'anthropic-api' | 'openai-compatible' = 'claude-code';
    const p = new SwitchableProvider({ 'claude-code': cli, 'anthropic-api': api, 'openai-compatible': other }, () => choice);
    const req = { task: 'job.extract' as const, system: 's', prompt: 'p', schema: (await import('../../src/shared/job.ts')).JobExtractionSchema, model: 'sonnet' as const, effort: 'low' as const, timeoutMs: 1000 };
    await p.generate(req);
    choice = 'anthropic-api';
    await p.generate(req);
    choice = 'openai-compatible';
    await p.generate(req);
    expect([cli.calls.length, api.calls.length, other.calls.length]).toEqual([1, 1, 1]);
  });
});
