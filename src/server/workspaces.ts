import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { firstName } from '../shared/names.ts';
import { AnthropicApiProvider } from './ai/anthropic-api.ts';
import { OpenAiCompatibleProvider } from './ai/openai-compatible.ts';
import { ClaudeCliProvider } from './ai/claude-cli.ts';
import { AiConnectionStore, SwitchableProvider } from './ai/connection.ts';
import { locateClaude } from './ai/locate.ts';
import type { AiCallObserver, AiProvider } from './ai/types.ts';
import { folderSegment } from './applications/folders.ts';
import { APP_NAME, DEFAULT_MAX_PARALLEL, defaultSuitsDir, type AppConfig } from './config.ts';
import { createContext, recordAiCall, type AppContext, type ContextOverrides } from './context.ts';
import { AppError } from './errors.ts';
import { createSafeFetcher, type SafeFetcher } from './jobs/retrieval/safe-fetch.ts';
import { SettingsService, type AppSettings, type SettingsPatch } from './services/settings.ts';
import { Database } from './storage/db.ts';
import { writeFileAtomic } from './storage/files.ts';
import { cleanTmp, ensureDataDirs, resolveDataPaths } from './storage/paths.ts';

/*
 * A workspace is what the interface calls a profile: one person (or one
 * career track) with its own resumes, job analyses, suits and settings. Each
 * has its own database and files, so nothing can cross between them, and the
 * app serves whichever one is active.
 *
 * The first workspace lives in the data folder itself, where everything was
 * kept before profiles existed; later ones live in workspaces/<id>/.
 */

const REGISTRY_FILE = 'workspaces.json';
const FOLDER = 'workspaces';
export const MAX_WORKSPACE_NAME = 40;
const FALLBACK_NAME = 'My profile';

/** How a new profile starts: the active one's way of working, but never its consent or billing choices. */
const INHERITED_SETTINGS = ['gapThreshold', 'model', 'effort', 'deepProfileAnalysis', 'defaultTemplate', 'paperSize', 'resumeLength'] as const satisfies ReadonlyArray<keyof AppSettings>;

const EntrySchema = z.object({
  id: z.string().uuid(),
  /** Null until the resume gives a first name to use. */
  name: z.string().min(1).max(MAX_WORKSPACE_NAME).nullable(),
  home: z.enum(['root', 'folder']),
  createdAt: z.string(),
});
const RegistrySchema = z.object({ version: z.literal(1), activeId: z.string().uuid(), workspaces: z.array(EntrySchema).min(1) });
type Entry = z.infer<typeof EntrySchema>;
type Registry = z.infer<typeof RegistrySchema>;

export interface WorkspaceView {
  id: string;
  name: string;
  active: boolean;
  createdAt: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class Workspaces {
  /** The active profile's context. Every read is forwarded, so code holding it never sees a profile that was switched away. */
  readonly ctx: AppContext;
  private current: AppContext;
  private registry: Registry;
  private switching = false;
  private readonly root: string;
  private readonly config: AppConfig;
  private readonly log: Console;
  private readonly ai: AiProvider;
  private readonly fetcher: SafeFetcher;
  private readonly launch: ContextOverrides['launch'];
  /** The chosen AI connection (Claude Code or the Claude API); null when a test supplies its own provider. */
  readonly connection: AiConnectionStore | null;
  /** The OpenAI-compatible connection, for listing the service's models in Settings. */
  readonly openaiCompatible: OpenAiCompatibleProvider | null;

  constructor(config: AppConfig, overrides: Omit<ContextOverrides, 'shared'> = {}) {
    this.config = config;
    this.root = config.dataDir;
    this.log = overrides.log ?? console;
    this.launch = overrides.launch;
    const rootPaths = resolveDataPaths(this.root);
    for (const dir of [this.root, join(this.root, FOLDER)]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    cleanTmp(rootPaths);

    // One Claude Code connection for the whole app; it reports to whichever profile is active.
    const observer: AiCallObserver = (r) => recordAiCall(this.current.db, r);
    // One spare, so the connection test in Settings never waits behind a full house.
    const maxConcurrent = (config.maxParallel ?? DEFAULT_MAX_PARALLEL) + 1;
    if (overrides.ai) {
      this.connection = null;
      this.openaiCompatible = null;
      this.ai = overrides.ai({ observer, sandboxDir: rootPaths.claudeSandbox });
    } else {
      const connection = new AiConnectionStore(this.root);
      this.connection = connection;
      const openaiCompatible = new OpenAiCompatibleProvider({
        apiKey: connection.openai.apiKey,
        baseUrl: connection.openai.baseUrl,
        models: connection.openai.models,
        serviceName: connection.openai.name,
        reasoningEffort: connection.openai.reasoningEffort,
        maxConcurrent,
        observer,
        log: this.log,
      });
      this.openaiCompatible = openaiCompatible;
      this.ai = new SwitchableProvider(
        {
          'claude-code': new ClaudeCliProvider({
            binaryPath: locateClaude(config.claudePath),
            sandboxDir: rootPaths.claudeSandbox,
            maxConcurrent,
            allowPaidUsage: () => this.current.settings.get().allowPaidUsage,
            observer,
          }),
          'anthropic-api': new AnthropicApiProvider({ apiKey: () => connection.apiKey(), baseUrl: () => connection.baseUrl(), maxConcurrent, observer, log: this.log }),
          'openai-compatible': openaiCompatible,
        },
        () => connection.provider,
      );
    }
    this.fetcher = overrides.fetcher ?? createSafeFetcher();

    this.registry = this.load();
    this.current = this.open(this.entry(this.registry.activeId));
    this.ctx = new Proxy({} as AppContext, { get: (_target, key) => Reflect.get(this.current, key) });
  }

  get activeId(): string {
    return this.registry.activeId;
  }

  /** The folder that holds every profile. */
  get dataDir(): string {
    return this.root;
  }

  list(): WorkspaceView[] {
    this.nameFromResume();
    return this.registry.workspaces.map((e) => this.view(e));
  }

  active(): WorkspaceView {
    this.nameFromResume();
    return this.view(this.entry(this.registry.activeId));
  }

  create(name: string): WorkspaceView {
    const clean = this.checkName(name);
    const entry: Entry = { id: randomUUID(), name: clean, home: 'folder', createdAt: new Date().toISOString() };
    const paths = resolveDataPaths(this.dirOf(entry), this.root);
    ensureDataDirs(paths);
    const db = new Database(paths.database);
    try {
      const from = this.current.settings.get();
      new SettingsService(db).update(Object.fromEntries(INHERITED_SETTINGS.map((k) => [k, from[k]])) as SettingsPatch);
    } finally {
      db.close();
    }
    this.registry.workspaces.push(entry);
    this.save();
    return this.view(entry);
  }

  rename(id: string, name: string): WorkspaceView {
    const entry = this.entry(id);
    entry.name = this.checkName(name, id);
    this.save();
    return this.view(entry);
  }

  async activate(id: string): Promise<WorkspaceView> {
    const entry = this.entry(id);
    if (id === this.registry.activeId) return this.view(entry);
    if (this.switching) throw new AppError('BUSY', 'Already switching profiles.', { status: 409, action: 'Wait a moment and try again.' });
    this.assertCanSwitch();
    this.switching = true;
    try {
      const next = this.open(entry);
      const previous = this.current;
      this.current = next;
      this.registry.activeId = id;
      this.save();
      await previous.close();
    } finally {
      this.switching = false;
    }
    return this.view(entry);
  }

  remove(id: string): void {
    const entry = this.entry(id);
    if (id === this.registry.activeId) {
      throw new AppError('PROFILE_ACTIVE', 'That profile is the one in use.', { status: 409, action: 'Switch to another profile first, then delete this one.' });
    }
    // Forget it before touching files, so a half-removed profile is never offered again.
    this.registry.workspaces = this.registry.workspaces.filter((e) => e.id !== id);
    this.save();
    const paths = resolveDataPaths(this.dirOf(entry), this.root);
    // Retries cover Windows, where a virus scanner can hold a file for a moment (they need `recursive`, even for a file).
    const gone = { recursive: true, force: true, maxRetries: 5 };
    if (entry.home === 'folder') {
      rmSync(paths.root, gone);
    } else {
      // The data folder also holds the other profiles: remove only this one's files.
      for (const path of [paths.database, `${paths.database}-wal`, `${paths.database}-shm`, paths.uploads, paths.documents]) rmSync(path, gone);
    }
  }

  /** After "Delete all my data" with a single profile, nothing of the person is kept: the next resume names it again. */
  forgetName(): void {
    if (this.registry.workspaces.length !== 1) return;
    this.entry(this.registry.activeId).name = null;
    this.save();
  }

  async close(): Promise<void> {
    // Cancel work and stop Claude Code first, so cancelled work can record that it stopped before the database closes.
    this.current.operations.shutdown();
    await this.ai.shutdown();
    await this.fetcher.close();
    await this.current.close();
  }

  /** Work in progress belongs to the active profile, so it has to finish first. */
  assertCanSwitch(): void {
    if (this.current.operations.listActive().length > 0) {
      throw new AppError('BUSY', 'Wait for the work in progress to finish (or cancel it) before switching profiles.', { status: 409 });
    }
  }

  private open(entry: Entry): AppContext {
    return createContext({ ...this.config, dataDir: this.dirOf(entry), suitsDir: this.suitsDirOf(entry) }, { log: this.log, launch: this.launch, shared: { ai: this.ai, fetcher: this.fetcher, runtimeRoot: this.root } });
  }

  /**
   * Where a profile's suits are saved by default. The first profile uses the
   * suit folder itself; each later one a folder of its own beside it
   * ("Perfect Suit (Priya)"), so two people's suits never share a folder.
   */
  private suitsDirOf(entry: Entry): string {
    const base = this.config.suitsDir ?? defaultSuitsDir();
    if (entry.home === 'root') return base;
    return join(dirname(base), folderSegment(`${basename(base) || APP_NAME} (${entry.name ?? entry.id.slice(0, 8)})`, entry.id));
  }

  private dirOf(entry: Entry): string {
    return entry.home === 'root' ? this.root : join(this.root, FOLDER, entry.id);
  }

  private entry(id: string): Entry {
    const entry = this.registry.workspaces.find((e) => e.id === id);
    if (!entry) throw new AppError('NOT_FOUND', 'That profile was not found.', { status: 404 });
    return entry;
  }

  private view(entry: Entry): WorkspaceView {
    return { id: entry.id, name: entry.name ?? FALLBACK_NAME, active: entry.id === this.registry.activeId, createdAt: entry.createdAt };
  }

  private checkName(raw: string, exceptId?: string): string {
    const name = raw.replace(/\s+/g, ' ').trim();
    if (!name) throw new AppError('INVALID_NAME', 'Give the profile a name.', { status: 400 });
    if (name.length > MAX_WORKSPACE_NAME) throw new AppError('INVALID_NAME', `Keep the name to ${MAX_WORKSPACE_NAME} characters or fewer.`, { status: 400 });
    if (/\p{Cc}/u.test(name)) throw new AppError('INVALID_NAME', 'The name contains characters that cannot be used.', { status: 400 });
    if (this.taken(name, exceptId)) throw new AppError('NAME_TAKEN', `There is already a profile called ${name}.`, { status: 409, action: 'Choose a different name.' });
    return name;
  }

  private taken(name: string, exceptId?: string): boolean {
    const wanted = name.toLocaleLowerCase();
    return this.registry.workspaces.some((e) => e.id !== exceptId && this.view(e).name.toLocaleLowerCase() === wanted);
  }

  /** The first profile is named after the person once their resume has been read. */
  private nameFromResume(): void {
    const entry = this.entry(this.registry.activeId);
    if (entry.name !== null) return;
    const name = firstName(this.current.profiles.summary().name)?.slice(0, MAX_WORKSPACE_NAME);
    if (!name || this.taken(name, entry.id)) return;
    entry.name = name;
    this.save();
  }

  private load(): Registry {
    const file = join(this.root, REGISTRY_FILE);
    if (existsSync(file)) {
      try {
        const registry = RegistrySchema.parse(JSON.parse(readFileSync(file, 'utf8')));
        if (!registry.workspaces.some((e) => e.id === registry.activeId)) registry.activeId = registry.workspaces[0]!.id;
        return registry;
      } catch (err) {
        renameSync(file, `${file}.unreadable`);
        this.log.warn(`The profile list could not be read (${(err as Error).message}); rebuilding it from the profile folders.`);
      }
    }
    return this.rebuild();
  }

  /** On first start, and if the list is ever lost: the data folder's own data plus every profile folder. */
  private rebuild(): Registry {
    const now = new Date().toISOString();
    const entries: Entry[] = [];
    const rootPaths = resolveDataPaths(this.root);
    const folders = readdirSync(join(this.root, FOLDER)).filter((id) => UUID.test(id) && existsSync(resolveDataPaths(join(this.root, FOLDER, id)).database));
    if (existsSync(rootPaths.database) || folders.length === 0) entries.push({ id: randomUUID(), name: null, home: 'root', createdAt: now });
    for (const id of folders) entries.push({ id, name: `Profile ${entries.length + 1}`, home: 'folder', createdAt: now });
    this.registry = { version: 1, activeId: entries[0]!.id, workspaces: entries };
    this.save();
    return this.registry;
  }

  private save(): void {
    writeFileAtomic(join(this.root, REGISTRY_FILE), `${JSON.stringify(this.registry, null, 2)}\n`);
  }
}
