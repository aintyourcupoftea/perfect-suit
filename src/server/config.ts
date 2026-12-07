import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { checkBaseUrl } from './ai/base-url.ts';

export const APP_NAME = 'Perfect Suit';
export const APP_VERSION = '1.0.0';
export const DEFAULT_PORT = 7848; // S-U-I-T on a phone keypad
/** How many pieces of AI work (analyses, tailoring runs, panel reads) run side by side; the rest wait their turn. */
export const DEFAULT_MAX_PARALLEL = 4;
export const MAX_PARALLEL_LIMIT = 8;

/**
 * `local` (the default) is the single-person app on one computer. `hosted`
 * serves many people from one server: accounts, a data folder per person,
 * the Claude API on the operator's key, and none of the features that reach
 * into a computer's own folders.
 */
export type AppMode = 'local' | 'hosted';

/** Which AI service a hosted server uses, set by the operator. Its key is a secret, loaded separately. */
export interface HostedAiConfig {
  provider: 'anthropic-api' | 'openai-compatible';
  /** Required for an OpenAI-compatible service; for the Claude API, another Anthropic-compatible address or null. */
  baseUrl: string | null;
  /** The model for each choice. Required (balanced) for an OpenAI-compatible service; for Claude, overrides of the defaults. */
  models: { sonnet: string | null; opus: string | null; haiku: string | null };
  /** Shown to people in the privacy notice and status ("OpenAI", "OpenRouter"…); derived from the address when null. */
  serviceName: string | null;
  reasoningEffort: boolean;
  /** The service needs no key (a model server on a private network). */
  keyless: boolean;
}

export interface HostedConfig {
  /** The address people use, e.g. https://suit.example.com. Requests for any other host or origin are refused. */
  publicOrigin: string;
  /** Fastify's trustProxy: true, a hop count, or a list of proxy addresses. False when the server faces the internet itself. */
  trustProxy: boolean | number | string;
  /** Who may create an account: anyone, people with an invite code, or no one (accounts made with the admin command). */
  signup: 'open' | 'invite' | 'closed';
  /** AI requests each person may make per UTC day; the operator pays for them. */
  dailyAiCalls: number;
  /** AI requests one person may have running at once. */
  perUserParallel: number;
  maxUsers: number;
  /** Days a sign-in lasts without use; a sign-in never lasts longer than 30 days. */
  sessionDays: number;
  ai: HostedAiConfig;
}

export interface AppConfig {
  /** Defaults to local. */
  mode?: AppMode;
  /** Present exactly when mode is hosted. */
  hosted?: HostedConfig;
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

function parseIntIn(name: string, value: string | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number from ${min} to ${max} (got "${value}")`);
  return n;
}

function parseTrustProxy(value: string | undefined): boolean | number | string {
  if (value === undefined || value === '' || value === 'false') return false;
  if (value === 'true') return true;
  if (/^\d+$/.test(value)) return Number(value);
  return value; // comma-separated addresses or CIDR ranges
}

/** The hosted settings, checked strictly: a hosted server that is misconfigured refuses to start. */
export function loadHostedConfig(env: NodeJS.ProcessEnv): HostedConfig {
  const raw = env.PERFECT_SUIT_PUBLIC_ORIGIN;
  if (!raw) throw new Error('PERFECT_SUIT_PUBLIC_ORIGIN is required in hosted mode (for example https://suit.example.com).');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`PERFECT_SUIT_PUBLIC_ORIGIN is not a valid address: "${raw}"`);
  }
  const local = LOOPBACK_HOSTS.has(url.hostname.replace(/^\[|\]$/g, ''));
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('PERFECT_SUIT_PUBLIC_ORIGIN must use https:// (plain http is allowed only for localhost, to try hosted mode out).');
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error('PERFECT_SUIT_PUBLIC_ORIGIN must be an origin only, like https://suit.example.com, with no path.');
  }
  const signup = env.PERFECT_SUIT_SIGNUP ?? 'invite';
  if (signup !== 'open' && signup !== 'invite' && signup !== 'closed') throw new Error(`PERFECT_SUIT_SIGNUP must be open, invite or closed (got "${signup}")`);
  return {
    publicOrigin: url.origin,
    trustProxy: parseTrustProxy(env.PERFECT_SUIT_TRUST_PROXY),
    signup,
    dailyAiCalls: parseIntIn('PERFECT_SUIT_DAILY_AI_CALLS', env.PERFECT_SUIT_DAILY_AI_CALLS, 60, 1, 100_000),
    perUserParallel: parseIntIn('PERFECT_SUIT_USER_PARALLEL', env.PERFECT_SUIT_USER_PARALLEL, 2, 1, MAX_PARALLEL_LIMIT),
    maxUsers: parseIntIn('PERFECT_SUIT_MAX_USERS', env.PERFECT_SUIT_MAX_USERS, 1000, 1, 10_000_000),
    sessionDays: parseIntIn('PERFECT_SUIT_SESSION_DAYS', env.PERFECT_SUIT_SESSION_DAYS, 14, 1, 30),
    ai: loadHostedAiConfig(env),
  };
}

const MODEL_NAME = /^[\w.:/@+-]{1,200}$/;

export function loadHostedAiConfig(env: NodeJS.ProcessEnv): HostedAiConfig {
  const provider = env.PERFECT_SUIT_AI_PROVIDER?.trim() || 'anthropic-api';
  if (provider !== 'anthropic-api' && provider !== 'openai-compatible') {
    throw new Error(`PERFECT_SUIT_AI_PROVIDER must be anthropic-api or openai-compatible in hosted mode (got "${provider}"). Claude Code can't serve other people.`);
  }
  const flag = (name: string): boolean => {
    const v = env[name]?.trim().toLowerCase();
    if (!v || v === '0' || v === 'false') return false;
    if (v === '1' || v === 'true') return true;
    throw new Error(`${name} must be 1 or 0 (got "${env[name]}")`);
  };
  const model = (name: string): string | null => {
    const v = env[name]?.trim();
    if (!v) return null;
    if (!MODEL_NAME.test(v)) throw new Error(`${name} is not a model name: "${v}"`);
    return v;
  };
  const rawUrl = env.PERFECT_SUIT_AI_BASE_URL?.trim() || null;
  let baseUrl: string | null = null;
  if (rawUrl) {
    try {
      baseUrl = checkBaseUrl(rawUrl, { allowHttp: flag('PERFECT_SUIT_AI_ALLOW_HTTP') });
    } catch (err) {
      throw new Error(`PERFECT_SUIT_AI_BASE_URL: ${(err as Error).message} Set PERFECT_SUIT_AI_ALLOW_HTTP=1 only for a model server on a private network.`);
    }
  }
  const models = { sonnet: model('PERFECT_SUIT_AI_MODEL'), opus: model('PERFECT_SUIT_AI_MODEL_THOROUGH'), haiku: model('PERFECT_SUIT_AI_MODEL_FAST') };
  if (provider === 'openai-compatible') {
    if (!baseUrl) throw new Error('PERFECT_SUIT_AI_BASE_URL is required for an OpenAI-compatible service (for example https://api.openai.com/v1 or https://openrouter.ai/api/v1).');
    if (!models.sonnet) throw new Error('PERFECT_SUIT_AI_MODEL is required for an OpenAI-compatible service: the model to use (PERFECT_SUIT_AI_MODEL_THOROUGH and _FAST are optional).');
  }
  const serviceName = env.PERFECT_SUIT_AI_SERVICE_NAME?.trim() || null;
  if (serviceName && serviceName.length > 60) throw new Error('PERFECT_SUIT_AI_SERVICE_NAME is longer than 60 characters.');
  return { provider, baseUrl, models, serviceName, reasoningEffort: flag('PERFECT_SUIT_AI_REASONING_EFFORT'), keyless: flag('PERFECT_SUIT_AI_KEYLESS') };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const modeRaw = env.PERFECT_SUIT_MODE ?? 'local';
  if (modeRaw !== 'local' && modeRaw !== 'hosted') throw new Error(`PERFECT_SUIT_MODE must be local or hosted (got "${modeRaw}")`);
  const mode: AppMode = modeRaw;
  const level = env.PERFECT_SUIT_LOG_LEVEL as AppConfig['logLevel'] | undefined;
  const dataDir = env.PERFECT_SUIT_DATA_DIR && env.PERFECT_SUIT_DATA_DIR.length > 0 ? env.PERFECT_SUIT_DATA_DIR : defaultDataDir(platform(), env);

  if (mode === 'hosted') {
    const hosted = loadHostedConfig(env);
    return {
      mode,
      hosted,
      // Behind a reverse proxy or in a container, the server listens on every interface.
      host: env.PERFECT_SUIT_HOST ?? '0.0.0.0',
      port: parsePort(env.PERFECT_SUIT_PORT ?? env.PORT),
      dataDir,
      // Claude Code is never used in hosted mode: a subscription can't serve other people.
      claudePath: null,
      webDistDir: null,
      logLevel: level ?? 'info',
      maxParallel: parseParallel(env.PERFECT_SUIT_MAX_PARALLEL),
    };
  }

  const host = env.PERFECT_SUIT_HOST ?? '127.0.0.1';
  // Exposing the server beyond loopback requires an explicit, deliberate opt-in:
  // the app has no user accounts and is designed for a single local user.
  if (!LOOPBACK_HOSTS.has(host) && env.PERFECT_SUIT_ALLOW_NON_LOOPBACK !== 'I_UNDERSTAND_THE_RISK') {
    throw new Error(
      `Refusing to bind to "${host}". Perfect Suit is a single-user local app and only listens on loopback (127.0.0.1). To serve other people, use hosted mode (PERFECT_SUIT_MODE=hosted).`,
    );
  }
  return {
    mode,
    host,
    port: parsePort(env.PERFECT_SUIT_PORT),
    dataDir,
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
