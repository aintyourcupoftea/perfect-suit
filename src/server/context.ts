import { randomUUID } from 'node:crypto';
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ClaudeCliProvider } from './ai/claude-cli.ts';
import { locateClaude } from './ai/locate.ts';
import type { AiCallObserver, AiProvider } from './ai/types.ts';
import { ApplicationService } from './applications/service.ts';
import { SuitFolders } from './applications/suit-folders.ts';
import { DEFAULT_MAX_PARALLEL, defaultDownloadsDir, defaultSuitsDir, type AppConfig } from './config.ts';
import { FittingService } from './jobs/fittings.ts';
import { createSafeFetcher, type SafeFetcher } from './jobs/retrieval/safe-fetch.ts';
import { ProfileService } from './profile/service.ts';
import { ScreeningService } from './screening/service.ts';
import { OperationRunner } from './services/operations.ts';
import { SettingsService } from './services/settings.ts';
import { Database } from './storage/db.ts';
import { cleanTmp, ensureDataDirs, resolveDataPaths, type DataPaths } from './storage/paths.ts';
import { TailoringService } from './tailoring/service.ts';

export interface AppContext {
  config: AppConfig;
  paths: DataPaths;
  db: Database;
  ai: AiProvider;
  settings: SettingsService;
  operations: OperationRunner;
  profiles: ProfileService;
  fittings: FittingService;
  tailoring: TailoringService;
  applications: ApplicationService;
  /** Saved suits on disk, and tidying the browser's download folder. */
  suitFolders: SuitFolders;
  screening: ScreeningService;
  fetcher: SafeFetcher;
  diagnostics(): Record<string, unknown>;
  deleteAllData(): void;
  close(): Promise<void>;
}

export interface ContextOverrides {
  /** Provide a different AI provider (tests use a scripted one). */
  ai?: (deps: { observer: AiCallObserver; sandboxDir: string }) => AiProvider;
  fetcher?: SafeFetcher;
  log?: Console;
  /** Opens folders in the file manager; tests record the call instead of opening Finder. */
  launch?: (command: string, args: string[]) => void;
  /**
   * Services owned by the caller and shared by every profile: one Claude Code
   * connection and one fetcher. The context uses them but leaves them running
   * when it closes, and leaves the shared scratch folders to their owner.
   */
  shared?: { ai: AiProvider; fetcher: SafeFetcher; runtimeRoot: string };
}

/** Diagnostics record metadata only — never prompts, resumes or outputs. */
export function recordAiCall(db: Database, r: Parameters<AiCallObserver>[0]): void {
  db.run(
    `INSERT INTO ai_calls (id, operation_id, task, provider, model, status, error_code, duration_ms, input_chars, output_tokens, cost_estimate_usd, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    randomUUID(),
    r.operationId,
    r.task,
    r.provider,
    r.model,
    r.ok ? 'ok' : 'error',
    r.errorCode,
    r.durationMs,
    r.inputChars,
    r.outputTokens,
    r.costEstimateUsd,
    new Date().toISOString(),
  );
  db.run('DELETE FROM ai_calls WHERE id NOT IN (SELECT id FROM ai_calls ORDER BY created_at DESC LIMIT 500)');
}

export function createContext(config: AppConfig, overrides: ContextOverrides = {}): AppContext {
  const shared = overrides.shared;
  const paths = resolveDataPaths(config.dataDir, shared?.runtimeRoot ?? config.dataDir);
  ensureDataDirs(paths);
  if (!shared) cleanTmp(paths);
  const db = new Database(paths.database);
  // `ai` is assigned below; the privacy check reads it only when asked, long after.
  const settings = new SettingsService(db, () => ai.serviceKey?.() ?? 'anthropic');
  const parallel = config.maxParallel ?? DEFAULT_MAX_PARALLEL;
  const operations = new OperationRunner(db, overrides.log ?? console, parallel);
  operations.recoverInterrupted();
  operations.prune(14 * 24 * 3600_000);

  const observer: AiCallObserver = (r) => recordAiCall(db, r);
  const ai: AiProvider =
    shared?.ai ??
    (overrides.ai
      ? overrides.ai({ observer, sandboxDir: paths.claudeSandbox })
      : new ClaudeCliProvider({
          binaryPath: locateClaude(config.claudePath),
          sandboxDir: paths.claudeSandbox,
          // One spare, so the connection test in Settings never waits behind a full house.
          maxConcurrent: parallel + 1,
          allowPaidUsage: () => settings.get().allowPaidUsage,
          observer,
        }));

  const profiles = new ProfileService({ db, ai, settings, operations, uploadsDir: paths.uploads });
  const fittings = new FittingService({ db, ai, settings, operations, profiles });
  fittings.refreshOutdatedScores();
  const tailoring = new TailoringService({ db, ai, settings, operations, profiles, fittings, documentsDir: paths.documents });
  const applications = new ApplicationService({ db, settings, documentsDir: paths.documents });
  const screening = new ScreeningService({ ai, settings, operations, applications });
  const suitFolders = new SuitFolders({
    db,
    settings,
    applications,
    defaultRoot: config.suitsDir ?? defaultSuitsDir(),
    downloadsDir: config.downloadsDir ?? defaultDownloadsDir(),
    launch: overrides.launch,
  });
  const fetcher = shared?.fetcher ?? overrides.fetcher ?? createSafeFetcher();

  return {
    config,
    paths,
    db,
    ai,
    settings,
    operations,
    profiles,
    fittings,
    tailoring,
    applications,
    suitFolders,
    screening,
    fetcher,
    diagnostics() {
      const calls = db.all<{ task: string; status: string; error_code: string | null; duration_ms: number; model: string | null; created_at: string }>(
        'SELECT task, status, error_code, duration_ms, model, created_at FROM ai_calls ORDER BY created_at DESC LIMIT 20',
      );
      const counts = db.get<{ total: number; errors: number }>("SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS errors FROM ai_calls");
      const sizes = {
        profiles: db.get<{ n: number }>('SELECT COUNT(*) AS n FROM profile_versions')?.n ?? 0,
        fittings: db.get<{ n: number }>('SELECT COUNT(*) AS n FROM fittings')?.n ?? 0,
        applications: db.get<{ n: number }>('SELECT COUNT(*) AS n FROM applications')?.n ?? 0,
      };
      return { recentAiCalls: calls, aiCallCount: counts?.total ?? 0, aiErrorCount: counts?.errors ?? 0, records: sizes, node: process.versions.node };
    },
    deleteAllData() {
      db.transaction(() => {
        for (const table of ['suit_folders', 'document_files', 'documents', 'applications', 'fittings', 'profile_revisions', 'profile_versions', 'resume_files', 'operations', 'ai_calls', 'settings']) {
          db.run(`DELETE FROM ${table}`);
        }
      });
      for (const dir of [paths.uploads, paths.documents]) {
        for (const f of readdirSync(dir)) rmSync(join(dir, f), { force: true });
      }
      db.checkpoint();
      db.raw.exec('VACUUM');
    },
    async close() {
      operations.shutdown();
      if (!shared) {
        await ai.shutdown();
        await fetcher.close();
      }
      db.close();
    },
  };
}
