import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { writeFileAtomic } from '../storage/files.ts';
import type { AiProvider, ProviderStatus, StructuredRequest, StructuredResponse } from './types.ts';

/*
 * Which AI connection a local install uses: the person's own Claude Code
 * (the default, on their subscription) or the Claude API with a key they
 * provide. One choice for the whole install, shared by every profile.
 *
 * The key is stored in the private data folder with owner-only permissions,
 * like Claude Code keeps its own credentials, and never sent back to the
 * browser: the interface only learns that a key is set and its last four
 * characters.
 */

export const AI_CONNECTIONS = ['claude-code', 'anthropic-api'] as const;
export type AiConnectionKind = (typeof AI_CONNECTIONS)[number];

const FILE = 'ai-connection.json';
const MAX_KEY = 512;

const StoredSchema = z.object({
  provider: z.enum(AI_CONNECTIONS),
  apiKey: z.string().min(1).max(MAX_KEY).nullable(),
  baseUrl: z.string().url().max(512).nullable(),
});
type Stored = z.infer<typeof StoredSchema>;

export const ConnectionPatchSchema = z
  .object({
    provider: z.enum(AI_CONNECTIONS),
    /** A new key; null removes the stored one; leave it out to keep it. */
    apiKey: z.string().trim().min(8).max(MAX_KEY).regex(/^[\x21-\x7e]+$/, 'An API key has no spaces or unusual characters.').nullable(),
    /** Another Anthropic-compatible address (a gateway or proxy); null for the Anthropic API itself. */
    baseUrl: z.string().trim().url().max(512).nullable(),
  })
  .partial()
  .strict();
export type ConnectionPatch = z.infer<typeof ConnectionPatchSchema>;

export interface ConnectionView {
  provider: AiConnectionKind;
  hasKey: boolean;
  /** The last four characters, so the person can tell which key it is. */
  keyHint: string | null;
  keySource: 'settings' | 'environment' | null;
  baseUrl: string | null;
}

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

  /** The key to use: the one saved in Settings, else one from the environment. Only read when the API is the chosen connection. */
  apiKey(): string | null {
    return this.stored.apiKey ?? this.envKey();
  }

  baseUrl(): string | null {
    return this.stored.baseUrl;
  }

  view(): ConnectionView {
    const key = this.apiKey();
    return {
      provider: this.stored.provider,
      hasKey: key !== null,
      keyHint: key ? key.slice(-4) : null,
      keySource: this.stored.apiKey ? 'settings' : key ? 'environment' : null,
      baseUrl: this.stored.baseUrl,
    };
  }

  update(patch: ConnectionPatch): ConnectionView {
    const next: Stored = { ...this.stored };
    if (patch.provider !== undefined) next.provider = patch.provider;
    if (patch.apiKey !== undefined) next.apiKey = patch.apiKey;
    if (patch.baseUrl !== undefined) {
      if (patch.baseUrl !== null && !/^https:\/\//i.test(patch.baseUrl) && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(patch.baseUrl)) {
        throw new AppError('INVALID_BASE_URL', 'Use an https:// address (plain http only for this computer).', { status: 400 });
      }
      next.baseUrl = patch.baseUrl;
    }
    this.stored = next;
    writeFileAtomic(this.file, `${JSON.stringify(next, null, 2)}\n`);
    return this.view();
  }

  private envKey(): string | null {
    const value = this.env.PERFECT_SUIT_ANTHROPIC_API_KEY || this.env.ANTHROPIC_API_KEY;
    return value && value.trim() ? value.trim() : null;
  }

  /**
   * A stray ANTHROPIC_API_KEY never switches anyone to per-token billing on
   * its own: the API is used only when chosen in Settings, or named in
   * PERFECT_SUIT_AI_PROVIDER for a first start.
   */
  private load(): Stored {
    const initial = this.env.PERFECT_SUIT_AI_PROVIDER === 'anthropic-api' ? 'anthropic-api' : 'claude-code';
    const fallback: Stored = { provider: initial, apiKey: null, baseUrl: null };
    if (!existsSync(this.file)) return fallback;
    try {
      return StoredSchema.parse(JSON.parse(readFileSync(this.file, 'utf8')));
    } catch {
      return fallback;
    }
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
}
