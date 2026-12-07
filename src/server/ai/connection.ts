import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { ModelChoice } from '../../shared/common.ts';
import { writeFileAtomic } from '../storage/files.ts';
import { checkBaseUrl } from './base-url.ts';
import { serviceNameFor, type ModelMap } from './openai-compatible.ts';
import type { AiProvider, ProviderStatus, StructuredRequest, StructuredResponse } from './types.ts';

/*
 * Which AI connection a local install uses: the person's own Claude Code
 * (the default, on their subscription), the Claude API with a key, or any
 * OpenAI-compatible service (OpenAI, OpenRouter, Groq, a model on this
 * computer…) with its address, key and models. One choice for the whole
 * install, shared by every profile; each connection keeps its own settings,
 * so switching back and forth loses nothing.
 *
 * Keys are stored in the private data folder with owner-only permissions,
 * like Claude Code keeps its own credentials, and never sent back to the
 * browser: the interface only learns that a key is set and its last four
 * characters.
 */

export const AI_CONNECTIONS = ['claude-code', 'anthropic-api', 'openai-compatible'] as const;
export type AiConnectionKind = (typeof AI_CONNECTIONS)[number];

/** The app's three model choices, as an OpenAI-compatible connection names them. */
export const MODEL_SLOTS = { balanced: 'sonnet', thorough: 'opus', fast: 'haiku' } as const satisfies Record<string, ModelChoice>;
type Slot = keyof typeof MODEL_SLOTS;

const FILE = 'ai-connection.json';
const MAX_KEY = 512;

const Key = z.string().trim().min(8).max(MAX_KEY).regex(/^[\x21-\x7e]+$/, 'An API key has no spaces or unusual characters.');
const Url = z.string().trim().max(512);
const ModelId = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[\w.:/@+-]+$/, 'A model name has no spaces.');

const SlotModels = z.object({ balanced: ModelId.nullable(), thorough: ModelId.nullable(), fast: ModelId.nullable() });

const StoredSchema = z.object({
  version: z.literal(2),
  provider: z.enum(AI_CONNECTIONS),
  anthropic: z.object({ apiKey: z.string().min(1).max(MAX_KEY).nullable(), baseUrl: z.string().max(512).nullable() }),
  openai: z.object({
    apiKey: z.string().min(1).max(MAX_KEY).nullable(),
    baseUrl: z.string().max(512).nullable(),
    models: SlotModels,
    reasoningEffort: z.boolean(),
    name: z.string().max(60).nullable(),
  }),
});
type Stored = z.infer<typeof StoredSchema>;

/** The first version kept only the Claude API's key and address. */
const StoredV1Schema = z.object({ provider: z.enum(['claude-code', 'anthropic-api']), apiKey: z.string().nullable(), baseUrl: z.string().nullable() });

export const ConnectionPatchSchema = z
  .object({
    provider: z.enum(AI_CONNECTIONS),
    /** For each field: a new value, null to clear it, or leave it out to keep it. */
    anthropic: z.object({ apiKey: Key.nullable(), baseUrl: Url.nullable() }).partial().strict(),
    openai: z
      .object({
        apiKey: Key.nullable(),
        baseUrl: Url.nullable(),
        models: SlotModels.partial().strict(),
        reasoningEffort: z.boolean(),
        name: z.string().trim().max(60).nullable(),
      })
      .partial()
      .strict(),
  })
  .partial()
  .strict();
export type ConnectionPatch = z.infer<typeof ConnectionPatchSchema>;

interface KeyView {
  hasKey: boolean;
  /** The last four characters, so the person can tell which key it is. */
  keyHint: string | null;
  keySource: 'settings' | 'environment' | null;
  baseUrl: string | null;
}

export interface ConnectionView {
  provider: AiConnectionKind;
  anthropic: KeyView;
  openai: KeyView & { models: Record<Slot, string | null>; reasoningEffort: boolean; name: string | null; service: string };
}

const emptyStored = (provider: AiConnectionKind): Stored => ({
  version: 2,
  provider,
  anthropic: { apiKey: null, baseUrl: null },
  openai: { apiKey: null, baseUrl: null, models: { balanced: null, thorough: null, fast: null }, reasoningEffort: false, name: null },
});

const env1 = (env: NodeJS.ProcessEnv, ...names: string[]): string | null => {
  for (const n of names) {
    const v = env[n]?.trim();
    if (v) return v;
  }
  return null;
};

export class AiConnectionStore {
  private readonly file: string;
  private readonly env: NodeJS.ProcessEnv;
  private stored: Stored;

  constructor(dataDir: string, env: NodeJS.ProcessEnv = process.env) {
    this.file = join(dataDir, FILE);
    this.env = env;
    this.stored = this.load();
  }

  get provider(): AiConnectionKind {
    return this.stored.provider;
  }

  /** The Claude API key: the one saved in Settings, else one from the environment. Only read when the Claude API is the chosen connection. */
  apiKey(): string | null {
    return this.stored.anthropic.apiKey ?? env1(this.env, 'PERFECT_SUIT_ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEY');
  }

  baseUrl(): string | null {
    return this.stored.anthropic.baseUrl;
  }

  openai = {
    apiKey: (): string | null => this.stored.openai.apiKey ?? env1(this.env, 'PERFECT_SUIT_AI_API_KEY'),
    baseUrl: (): string | null => this.stored.openai.baseUrl ?? env1(this.env, 'PERFECT_SUIT_AI_BASE_URL'),
    models: (): ModelMap => {
      const m = this.openaiModels();
      return { sonnet: m.balanced, opus: m.thorough, haiku: m.fast };
    },
    reasoningEffort: (): boolean => this.stored.openai.reasoningEffort,
    name: (): string | null => this.stored.openai.name,
  };

  private openaiModels(): Record<Slot, string | null> {
    const m = this.stored.openai.models;
    return {
      balanced: m.balanced ?? env1(this.env, 'PERFECT_SUIT_AI_MODEL'),
      thorough: m.thorough ?? env1(this.env, 'PERFECT_SUIT_AI_MODEL_THOROUGH'),
      fast: m.fast ?? env1(this.env, 'PERFECT_SUIT_AI_MODEL_FAST'),
    };
  }

  view(): ConnectionView {
    const keyView = (stored: string | null, effective: string | null, baseUrl: string | null): KeyView => ({
      hasKey: effective !== null,
      keyHint: effective ? effective.slice(-4) : null,
      keySource: stored ? 'settings' : effective ? 'environment' : null,
      baseUrl,
    });
    const o = this.stored.openai;
    return {
      provider: this.stored.provider,
      anthropic: keyView(this.stored.anthropic.apiKey, this.apiKey(), this.stored.anthropic.baseUrl),
      openai: {
        ...keyView(o.apiKey, this.openai.apiKey(), this.openai.baseUrl()),
        models: this.openaiModels(),
        reasoningEffort: o.reasoningEffort,
        name: o.name,
        service: o.name || serviceNameFor(this.openai.baseUrl()),
      },
    };
  }

  update(patch: ConnectionPatch): ConnectionView {
    const next: Stored = structuredClone(this.stored);
    if (patch.provider !== undefined) next.provider = patch.provider;
    const url = (v: string | null): string | null => (v === null || v.trim() === '' ? null : checkBaseUrl(v, { allowPrivateHttp: true }));
    if (patch.anthropic) {
      if (patch.anthropic.apiKey !== undefined) next.anthropic.apiKey = patch.anthropic.apiKey;
      if (patch.anthropic.baseUrl !== undefined) next.anthropic.baseUrl = url(patch.anthropic.baseUrl);
    }
    if (patch.openai) {
      const o = patch.openai;
      if (o.apiKey !== undefined) next.openai.apiKey = o.apiKey;
      if (o.baseUrl !== undefined) next.openai.baseUrl = url(o.baseUrl);
      if (o.models) next.openai.models = { ...next.openai.models, ...o.models };
      if (o.reasoningEffort !== undefined) next.openai.reasoningEffort = o.reasoningEffort;
      if (o.name !== undefined) next.openai.name = o.name?.trim() ? o.name.trim() : null;
    }
    this.stored = next;
    writeFileAtomic(this.file, `${JSON.stringify(next, null, 2)}\n`);
    return this.view();
  }

  /**
   * A stray API key in the environment never switches anyone to per-token
   * billing on its own: another connection is used only when chosen in
   * Settings, or named in PERFECT_SUIT_AI_PROVIDER for a first start.
   */
  private load(): Stored {
    const named = this.env.PERFECT_SUIT_AI_PROVIDER;
    const initial: AiConnectionKind = named === 'anthropic-api' || named === 'openai-compatible' ? named : 'claude-code';
    if (!existsSync(this.file)) return emptyStored(initial);
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as unknown;
      const v2 = StoredSchema.safeParse(raw);
      if (v2.success) return v2.data;
      const v1 = StoredV1Schema.safeParse(raw);
      if (v1.success) return { ...emptyStored(v1.data.provider), anthropic: { apiKey: v1.data.apiKey, baseUrl: v1.data.baseUrl } };
    } catch {
      /* unreadable: start from the defaults */
    }
    return emptyStored(initial);
  }
}

/** Forwards every call to whichever connection is chosen right now. */
export class SwitchableProvider implements AiProvider {
  private readonly providers: Record<AiConnectionKind, AiProvider>;
  private readonly choice: () => AiConnectionKind;

  constructor(providers: Record<AiConnectionKind, AiProvider>, choice: () => AiConnectionKind) {
    this.providers = providers;
    this.choice = choice;
  }

  private get current(): AiProvider {
    return this.providers[this.choice()];
  }

  get id(): string {
    return this.current.id;
  }

  get label(): string {
    return this.current.label;
  }

  status(opts?: { refresh?: boolean }): Promise<ProviderStatus> {
    return this.current.status(opts);
  }

  generate<T>(req: StructuredRequest<T>): Promise<StructuredResponse<T>> {
    return this.current.generate(req);
  }

  async shutdown(): Promise<void> {
    await Promise.all(Object.values(this.providers).map((p) => p.shutdown()));
  }

  serviceKey(): string {
    return this.current.serviceKey?.() ?? 'anthropic';
  }

  /** The chosen connection's provider, for features only some have (listing models). */
  provider(kind: AiConnectionKind): AiProvider {
    return this.providers[kind];
  }
}
