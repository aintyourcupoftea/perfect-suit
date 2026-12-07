import { homedir, platform } from 'node:os';
import { join } from 'node:path';

export const APP_NAME = 'Perfect Suit';
export const APP_VERSION = '1.0.0';
export const DEFAULT_PORT = 7848; // S-U-I-T on a phone keypad
/** How many pieces of AI work (analyses, tailoring runs, panel reads) run side by side; the rest wait their turn. */
export const DEFAULT_MAX_PARALLEL = 4;
export const MAX_PARALLEL_LIMIT = 8;

export interface AppConfig {
  host: string;
  port: number;
  dataDir: string;
  /** Explicit path to the claude binary; otherwise resolved from PATH and known install locations. */
  claudePath: string | null;
  /** Directory with the built frontend (served statically when present). */
  webDistDir: string | null;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'silent';
  /** How much AI work runs at once (each piece is one Claude Code process). Defaults to DEFAULT_MAX_PARALLEL. */
  maxParallel?: number;
  /** Where saved suits go unless Settings says otherwise. Defaults to defaultSuitsDir(). */
  suitsDir?: string;
  /** The browser's download folder, looked through by "Tidy Downloads". Defaults to ~/Downloads. */
  downloadsDir?: string;
}

/** Saved suits: a folder in Documents, where people look for files they made, on every system. */
export function defaultSuitsDir(home: string = homedir()): string {
  return join(home, 'Documents', APP_NAME);
}

export function defaultDownloadsDir(home: string = homedir()): string {
  return join(home, 'Downloads');
}

/**
 * Each system's own place for an app's private data: Application Support on
 * a Mac, Local AppData on Windows (not Roaming, which can be copied to an
 * employer's servers), and the XDG data folder elsewhere.
 */
export function defaultDataDir(os: NodeJS.Platform = platform(), env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  if (os === 'darwin') return join(home, 'Library', 'Application Support', APP_NAME);
  if (os === 'win32') return join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), APP_NAME);
  const xdg = env.XDG_DATA_HOME;
  return join(xdg && xdg.length > 0 ? xdg : join(home, '.local', 'share'), 'perfect-suit');
}

function parsePort(value: string | undefined): number {
  if (!value) return DEFAULT_PORT;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1024 || n > 65535) {
    throw new Error(`PERFECT_SUIT_PORT must be an integer between 1024 and 65535 (got "${value}")`);
  }
  return n;
}

function parseParallel(value: string | undefined): number {
  if (!value) return DEFAULT_MAX_PARALLEL;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > MAX_PARALLEL_LIMIT) {
    throw new Error(`PERFECT_SUIT_MAX_PARALLEL must be a whole number from 1 to ${MAX_PARALLEL_LIMIT} (got "${value}")`);
  }
  return n;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const host = env.PERFECT_SUIT_HOST ?? '127.0.0.1';
  // Exposing the server beyond loopback requires an explicit, deliberate opt-in:
  // the app has no user accounts and is designed for a single local user.
  if (!LOOPBACK_HOSTS.has(host) && env.PERFECT_SUIT_ALLOW_NON_LOOPBACK !== 'I_UNDERSTAND_THE_RISK') {
    throw new Error(
      `Refusing to bind to "${host}". Perfect Suit is a single-user local app and only listens on loopback (127.0.0.1).`,
    );
  }
  const level = env.PERFECT_SUIT_LOG_LEVEL as AppConfig['logLevel'] | undefined;
  return {
    host,
    port: parsePort(env.PERFECT_SUIT_PORT),
    dataDir: env.PERFECT_SUIT_DATA_DIR && env.PERFECT_SUIT_DATA_DIR.length > 0 ? env.PERFECT_SUIT_DATA_DIR : defaultDataDir(platform(), env),
    claudePath: env.PERFECT_SUIT_CLAUDE_PATH && env.PERFECT_SUIT_CLAUDE_PATH.length > 0 ? env.PERFECT_SUIT_CLAUDE_PATH : null,
    webDistDir: null,
    logLevel: level ?? 'info',
    maxParallel: parseParallel(env.PERFECT_SUIT_MAX_PARALLEL),
    ...(env.PERFECT_SUIT_SUITS_DIR ? { suitsDir: env.PERFECT_SUIT_SUITS_DIR } : {}),
    ...(env.PERFECT_SUIT_DOWNLOADS_DIR ? { downloadsDir: env.PERFECT_SUIT_DOWNLOADS_DIR } : {}),
  };
}

/** Replace the home directory prefix with "~" before showing a path in the UI. */
export function displayPath(path: string): string {
  const home = homedir();
  return path.startsWith(home) ? `~${path.slice(home.length)}` : path;
}
