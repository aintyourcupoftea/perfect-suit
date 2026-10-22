import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface DataPaths {
  root: string;
  database: string;
  uploads: string;
  documents: string;
  /** Empty working directory for Claude Code subprocesses: no CLAUDE.md, no project settings. */
  claudeSandbox: string;
  /** Scratch space for in-flight work; wiped on every start. */
  tmp: string;
}

/** `runtimeRoot` holds the scratch folders; every profile shares the data folder's own. */
export function resolveDataPaths(root: string, runtimeRoot: string = root): DataPaths {
  return {
    root,
    database: join(root, 'perfect-suit.db'),
    uploads: join(root, 'uploads'),
    documents: join(root, 'documents'),
    claudeSandbox: join(runtimeRoot, 'runtime', 'claude-sandbox'),
    tmp: join(runtimeRoot, 'runtime', 'tmp'),
  };
}

/** Create the data directory tree with owner-only permissions. */
export function ensureDataDirs(paths: DataPaths): void {
  for (const dir of [paths.root, paths.uploads, paths.documents, dirname(paths.tmp), paths.claudeSandbox, paths.tmp]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  }
}

/** Remove leftovers from a previous run (temporary files never outlive a process). */
export function cleanTmp(paths: DataPaths): void {
  if (!existsSync(paths.tmp)) return;
  for (const entry of readdirSync(paths.tmp)) rmSync(join(paths.tmp, entry), { recursive: true, force: true });
  // The sandbox must stay empty; anything that appears there is removed.
  if (existsSync(paths.claudeSandbox)) {
    for (const entry of readdirSync(paths.claudeSandbox)) rmSync(join(paths.claudeSandbox, entry), { recursive: true, force: true });
  }
}
