import { spawn, type ChildProcess } from 'node:child_process';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, win32 } from 'node:path';
import type { z } from 'zod';
import { AiError, classifyCliError } from './errors.ts';
import { toCliJsonSchema } from './json-schema.ts';
import { launchFor } from './locate.ts';
import type { AiCallObserver, AiProvider, ProviderProblem, ProviderStatus, StructuredRequest, StructuredResponse } from './types.ts';
import { displayPath } from '../config.ts';

const MAX_PROMPT_CHARS = 600_000; // Claude Code caps piped stdin at 10MB; stay far below.
const MAX_STDOUT_BYTES = 8 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
const STATUS_TTL_MS = 60_000;
const KILL_GRACE_MS = 3_000;

/** Auth methods that draw on a Claude subscription rather than per-token billing. */
const SUBSCRIPTION_AUTH = new Set(['claude.ai', 'oauth_token']);

export interface ClaudeCliOptions {
  binaryPath: string | null;
  sandboxDir: string;
  /** How many Claude Code processes may run at once; further calls wait their turn. Default 1. */
  maxConcurrent?: number;
  /** Whether the user explicitly allowed per-token (API/Console/cloud) billing. */
  allowPaidUsage: () => boolean;
  observer?: AiCallObserver;
  /** Test hook: extra environment variables for the child process. */
  extraEnv?: Record<string, string>;
}

/** What Windows programs (and Claude Code's sign-in, under %USERPROFILE%\.claude) need to run; nothing else is passed. */
const WINDOWS_PASSTHROUGH = [
  'SystemRoot',
  'windir',
  'ComSpec',
  'PATHEXT',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'USERNAME',
  'USERDOMAIN',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'TEMP',
  'TMP',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'OS',
  'HOME',
  'CLAUDE_CODE_GIT_BASH_PATH',
];

/**
 * The allowlisted environment for a Claude Code subprocess. Never the
 * parent's ANTHROPIC_* or cloud-provider variables, so a stray key can't
 * switch the person to per-token billing.
 */
export function claudeChildEnv(launch: { command: string; prefix: string[] }, platform: NodeJS.Platform = process.platform, parent: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const shared = {
    LANG: 'en_US.UTF-8',
    TERM: 'dumb',
    NO_COLOR: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
  };
  const env: Record<string, string> = {};
  if (platform === 'win32') {
    // Windows treats variable names case-insensitively; look them up the same way.
    const get = (name: string): string | undefined => Object.entries(parent).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
    for (const name of WINDOWS_PASSTHROUGH) {
      const value = get(name);
      if (value) env[name] = value;
    }
    const root = env.SystemRoot ?? 'C:\\Windows';
    const system = win32.join(root, 'System32');
    const dirs = [win32.dirname(launch.command), system, root, win32.join(system, 'Wbem'), win32.join(system, 'WindowsPowerShell', 'v1.0')];
    Object.assign(env, { PATH: [...new Set(dirs)].join(';') }, shared);
  } else {
    Object.assign(env, {
      PATH: [dirname(launch.command), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
      HOME: parent.HOME ?? homedir(),
      USER: parent.USER ?? userInfo().username,
      LOGNAME: parent.LOGNAME ?? parent.USER ?? userInfo().username,
      TMPDIR: parent.TMPDIR ?? tmpdir(),
      ...shared,
    });
  }
  // Respect a non-default Claude Code config location if the user has one.
  if (parent.CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = parent.CLAUDE_CONFIG_DIR;
  return env;
}

class Semaphore {
  private available: number;
  private waiters: Array<() => void> = [];
  constructor(count: number) {
    this.available = count;
  }
  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (this.available > 0) {
      this.available--;
      return () => this.release();
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        this.waiters = this.waiters.filter((w) => w !== grant);
        reject(new AiError('AI_CANCELLED'));
      };
      const grant = (): void => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiters.push(grant);
    });
    return () => this.release();
  }
  private release(): void {
    const next = this.waiters.shift();
    if (next) next();
    else this.available++;
  }
}

interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  spawnError: NodeJS.ErrnoException | null;
}

/**
 * Invokes the user's own, unmodified Claude Code binary in print mode.
 *
 * Every call runs with a fixed argument template:
 *  - no tools at all (`--tools ""`), no MCP servers, no slash commands;
 *  - `--safe-mode --restricted --setting-sources ""` so no CLAUDE.md, hooks,
 *    plugins or settings (including apiKeyHelper/env) can alter behaviour;
 *  - `--no-session-persistence` so transcripts are not written to ~/.claude;
 *  - an application-authored system prompt; user/web content only via stdin;
 *  - an empty sandbox working directory and an allowlisted environment
 *    (ANTHROPIC_API_KEY and friends are never passed, so a stray key can't
 *    silently switch the user to per-token billing).
 */
export class ClaudeCliProvider implements AiProvider {
  readonly id = 'claude-code-cli';
  readonly label = 'Claude Code (local installation, your Claude subscription)';
  private readonly opts: ClaudeCliOptions;
  private readonly semaphore: Semaphore;
  private readonly active = new Set<ChildProcess>();
  private cached: { value: ProviderStatus; at: number } | null = null;
  private probing: Promise<ProviderStatus> | null = null;
  private shuttingDown = false;

  constructor(opts: ClaudeCliOptions) {
    this.opts = opts;
    this.semaphore = new Semaphore(Math.max(1, opts.maxConcurrent ?? 1));
  }

  private run(binary: string, args: string[], input: string | null, timeoutMs: number, signal?: AbortSignal): Promise<ProcessResult> {
    return new Promise((resolve) => {
      const result: ProcessResult = { code: null, stdout: '', stderr: '', timedOut: false, aborted: false, spawnError: null };
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let settled = false;
      const launch = launchFor(binary);
      if (!launch) {
        result.spawnError = Object.assign(new Error('Unsupported Claude Code launcher'), { code: 'EUNSUPPORTED' });
        resolve(result);
        return;
      }
      let child: ChildProcess;
      try {
        child = spawn(launch.command, [...launch.prefix, ...args], {
          cwd: this.opts.sandboxDir,
          env: { ...claudeChildEnv(launch), ...(this.opts.extraEnv ?? {}) },
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
          windowsHide: true,
        });
      } catch (err) {
        result.spawnError = err as NodeJS.ErrnoException;
        resolve(result);
        return;
      }
      this.active.add(child);
      const timers: NodeJS.Timeout[] = [];
      const escalate = (): void => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        child.kill('SIGINT'); // lets Claude Code end the turn cleanly (on Windows every kill is immediate)
        timers.push(
          setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
          }, KILL_GRACE_MS),
          setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
          }, KILL_GRACE_MS * 2),
        );
      };
      const timeout = setTimeout(() => {
        result.timedOut = true;
        escalate();
      }, timeoutMs);
      const onAbort = (): void => {
        result.aborted = true;
        escalate();
      };
      if (signal?.aborted) onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });

      // Decoded once at the end, so a character split across chunks ("ö") is never garbled.
      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > MAX_STDOUT_BYTES) {
          escalate();
          return;
        }
        stdout.push(chunk);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderrBytes += chunk.length;
        if (stderrBytes <= MAX_STDERR_BYTES) stderr.push(chunk);
      });
      child.stdin?.on('error', () => {
        /* child exited before reading all input; reported via exit status */
      });
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        for (const t of timers) clearTimeout(t);
        signal?.removeEventListener('abort', onAbort);
        this.active.delete(child);
        result.stdout = Buffer.concat(stdout).toString('utf8');
        result.stderr = Buffer.concat(stderr).toString('utf8');
        resolve(result);
      };
      child.on('error', (err: NodeJS.ErrnoException) => {
        result.spawnError = err;
        finish();
      });
      child.on('close', (code) => {
        result.code = code;
        finish();
      });
      if (input !== null) child.stdin?.end(input, 'utf8');
      else child.stdin?.end();
    });
  }

  async status(opts: { refresh?: boolean } = {}): Promise<ProviderStatus> {
    if (!opts.refresh && this.cached && Date.now() - this.cached.at < STATUS_TTL_MS) {
      return this.withPaidPolicy(this.cached.value);
    }
    // Calls that start together share one check, instead of each launching Claude Code to ask the same thing.
    this.probing ??= this.probe().finally(() => {
      this.probing = null;
    });
    return this.withPaidPolicy(await this.probing);
  }

  /** Ask the installed Claude Code for its version and sign-in state, and remember the answer. */
  private async probe(): Promise<ProviderStatus> {
    const binary = this.opts.binaryPath;
    const base: ProviderStatus = {
      provider: this.id,
      label: this.label,
      installed: false,
      version: null,
      binary: binary ? displayPath(binary) : null,
      loggedIn: false,
      authMethod: null,
      subscriptionType: null,
      paidUsage: false,
      ready: false,
      problems: [],
      checkedAt: new Date().toISOString(),
    };
    if (!binary) {
      base.problems.push(problemFrom(new AiError('AI_NOT_INSTALLED')));
      this.cached = { value: base, at: Date.now() };
      return base;
    }
    const version = await this.run(binary, ['--version'], null, 15_000);
    if (version.spawnError?.code === 'EUNSUPPORTED') {
      base.problems.push({
        code: 'AI_NOT_INSTALLED',
        message: `Claude Code was found at ${displayPath(binary)}, but Perfect Suit can't start that kind of installation.`,
        action: 'Install Claude Code with its native installer (code.claude.com), or set PERFECT_SUIT_CLAUDE_PATH to the full path of claude.exe. Then click "Check again".',
      });
      this.cached = { value: base, at: Date.now() };
      return base;
    }
    if (version.spawnError || version.code !== 0) {
      base.problems.push(problemFrom(new AiError('AI_NOT_INSTALLED', { message: 'Claude Code is installed but could not be started.' })));
      this.cached = { value: base, at: Date.now() };
      return base;
    }
    base.installed = true;
    base.version = /(\d+\.\d+\.\d+)/.exec(version.stdout)?.[1] ?? version.stdout.trim().slice(0, 40);

    const auth = await this.run(binary, ['auth', 'status', '--json'], null, 20_000);
    let parsed: AuthStatusJson | null = null;
    try {
      parsed = JSON.parse(auth.stdout) as AuthStatusJson;
    } catch {
      parsed = null;
    }
    if (!parsed) {
      base.problems.push({
        code: 'AI_STATUS_UNKNOWN',
        message: 'Could not read Claude Code sign-in status.',
        action: 'Run `claude auth status` in a terminal to check it, then click "Check again".',
      });
    } else {
      base.loggedIn = parsed.loggedIn === true;
      base.authMethod = typeof parsed.authMethod === 'string' ? parsed.authMethod : null;
      base.subscriptionType = typeof parsed.subscriptionType === 'string' ? parsed.subscriptionType : null;
      const apiProvider = typeof parsed.apiProvider === 'string' ? parsed.apiProvider : 'firstParty';
      base.paidUsage = base.loggedIn && (!SUBSCRIPTION_AUTH.has(base.authMethod ?? '') || apiProvider !== 'firstParty');
      if (!base.loggedIn) base.problems.push(problemFrom(new AiError('AI_NOT_AUTHENTICATED')));
    }
    this.cached = { value: base, at: Date.now() };
    return base;
  }

  /** Apply the (live) paid-usage policy on top of a cached probe result. */
  private withPaidPolicy(s: ProviderStatus): ProviderStatus {
    const problems = s.problems.filter((p) => p.code !== 'AI_PAID_AUTH_BLOCKED');
    const paidBlocked = s.paidUsage && !this.opts.allowPaidUsage();
    if (paidBlocked) problems.push(problemFrom(new AiError('AI_PAID_AUTH_BLOCKED')));
    return { ...s, problems, ready: s.installed && s.loggedIn && !paidBlocked && problems.length === 0 };
  }

  private async ensureReady(): Promise<string> {
    const s = await this.status();
    const binary = this.opts.binaryPath;
    if (!binary || !s.installed) throw new AiError('AI_NOT_INSTALLED');
    if (!s.loggedIn) throw new AiError('AI_NOT_AUTHENTICATED');
    if (s.paidUsage && !this.opts.allowPaidUsage()) throw new AiError('AI_PAID_AUTH_BLOCKED');
    return binary;
  }

  async generate<T>(req: StructuredRequest<T>): Promise<StructuredResponse<T>> {
    if (this.shuttingDown) throw new AiError('AI_CANCELLED', { message: 'Perfect Suit is shutting down.' });
    if (req.prompt.length + req.system.length > MAX_PROMPT_CHARS) throw new AiError('AI_INPUT_TOO_LARGE');
    const started = Date.now();
    let attempts = 0;
    let lastModel: string | null = null;
    let outputTokens: number | null = null;
    let cost: number | null = null;
    const observe = (ok: boolean, errorCode: string | null): void => {
      this.opts.observer?.({
        task: req.task,
        operationId: req.operationId ?? null,
        provider: this.id,
        model: lastModel,
        ok,
        errorCode,
        durationMs: Date.now() - started,
        inputChars: req.prompt.length,
        outputTokens,
        costEstimateUsd: cost,
      });
    };

    try {
      const binary = await this.ensureReady();
      const release = await this.semaphore.acquire(req.signal);
      try {
        const schemaJson = JSON.stringify(toCliJsonSchema(req.schema));
        let prompt = req.prompt;
        for (;;) {
          attempts++;
          const args = [
            '--safe-mode',
            '--restricted',
            '--setting-sources', '',
            '--print',
            '--output-format', 'json',
            '--json-schema', schemaJson,
            '--tools', '',
            '--strict-mcp-config',
            '--disable-slash-commands',
            '--no-session-persistence',
            '--permission-mode', 'dontAsk',
            '--max-turns', '8',
            '--model', req.model,
            '--effort', req.effort,
            '--system-prompt', req.system,
          ];
          const res = await this.run(binary, args, prompt, req.timeoutMs, req.signal);
          if (res.aborted) throw new AiError('AI_CANCELLED');
          if (res.timedOut) throw new AiError('AI_TIMEOUT');
          if (res.spawnError) {
            this.cached = null;
            throw new AiError(res.spawnError.code === 'ENOENT' ? 'AI_NOT_INSTALLED' : 'AI_FAILED', { cause: res.spawnError });
          }
          const envelope = parseEnvelope(res.stdout);
          if (!envelope) {
            throw new AiError('AI_FAILED', {
              details: { exitCode: res.code, stderr: res.stderr.slice(0, 300) },
            });
          }
          lastModel = Object.keys(envelope.modelUsage ?? {})[0] ?? lastModel;
          outputTokens = typeof envelope.usage?.output_tokens === 'number' ? envelope.usage.output_tokens : outputTokens;
          cost = typeof envelope.total_cost_usd === 'number' ? (cost ?? 0) + envelope.total_cost_usd : cost;

          if (envelope.is_error === true || (envelope.subtype && envelope.subtype !== 'success')) {
            if (envelope.subtype === 'error_max_structured_output_retries' || envelope.subtype === 'error_max_turns') {
              throw new AiError('AI_BAD_OUTPUT');
            }
            const err = classifyCliError(String(envelope.result ?? envelope.errors?.join('; ') ?? ''), envelope.api_error_status ?? null);
            if (err.code === 'AI_NOT_AUTHENTICATED') this.cached = null;
            throw err;
          }
          if (envelope.structured_output === undefined || envelope.structured_output === null) {
            throw new AiError('AI_BAD_OUTPUT', { message: 'Claude finished without returning a structured result.' });
          }
          const parsed = req.schema.safeParse(envelope.structured_output);
          if (parsed.success) {
            observe(true, null);
            return {
              data: parsed.data,
              meta: { provider: this.id, model: lastModel, durationMs: Date.now() - started, outputTokens, costEstimateUsd: cost, attempts },
            };
          }
          if (attempts >= 2) throw new AiError('AI_BAD_OUTPUT');
          prompt = `${req.prompt}\n\n<validation_feedback>\nYour previous structured result failed validation:\n${formatIssues(parsed.error)}\nReturn a complete, corrected result.\n</validation_feedback>`;
        }
      } finally {
        release();
      }
    } catch (err) {
      const code = err instanceof AiError ? err.code : 'AI_FAILED';
      observe(false, code);
      if (err instanceof AiError) throw err;
      throw new AiError('AI_FAILED', { cause: err });
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    const children = [...this.active];
    for (const child of children) child.kill('SIGINT');
    if (children.length === 0) return;
    await new Promise((r) => setTimeout(r, 1500));
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  }
}

interface AuthStatusJson {
  loggedIn?: unknown;
  authMethod?: unknown;
  apiProvider?: unknown;
  subscriptionType?: unknown;
}

interface CliEnvelope {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: unknown;
  errors?: string[];
  structured_output?: unknown;
  api_error_status?: number | null;
  total_cost_usd?: number;
  usage?: { output_tokens?: number };
  modelUsage?: Record<string, unknown>;
}

function parseEnvelope(stdout: string): CliEnvelope | null {
  const text = stdout.trim();
  if (!text) return null;
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === 'object' ? (value as CliEnvelope) : null;
  } catch {
    // Defensive: take the last JSON object line if anything else was printed.
    const last = text.split('\n').reverse().find((l) => l.trim().startsWith('{'));
    if (!last) return null;
    try {
      return JSON.parse(last) as CliEnvelope;
    } catch {
      return null;
    }
  }
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 12)
    .map((i) => `- ${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('\n');
}

function problemFrom(err: AiError): ProviderProblem {
  return { code: err.code, message: err.message, action: err.action };
}
