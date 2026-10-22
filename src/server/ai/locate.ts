import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, join } from 'node:path';

type Env = Record<string, string | undefined>;

/** File names Claude Code is installed under. On Windows the extensionless `claude` is a bash script for Git Bash, so it is skipped. */
function names(platform: NodeJS.Platform): string[] {
  return platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
}

/** Places Claude Code is commonly installed when it is not on the server's PATH. */
function knownLocations(platform: NodeJS.Platform, env: Env): string[] {
  const home = homedir();
  if (platform === 'win32') {
    const profile = env.USERPROFILE ?? home;
    const local = env.LOCALAPPDATA ?? join(profile, 'AppData', 'Local');
    const roaming = env.APPDATA ?? join(profile, 'AppData', 'Roaming');
    return [
      join(profile, '.local', 'bin', 'claude.exe'), // native installer
      join(local, 'Microsoft', 'WinGet', 'Links', 'claude.exe'),
      join(roaming, 'npm', 'claude.cmd'),
      join(profile, 'scoop', 'shims', 'claude.exe'),
      join(profile, '.bun', 'bin', 'claude.exe'),
    ];
  }
  return [
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    '/usr/bin/claude',
    '/home/linuxbrew/.linuxbrew/bin/claude',
    join(home, '.local', 'bin', 'claude'),
    join(home, '.claude', 'local', 'claude'),
    join(home, '.npm-global', 'bin', 'claude'),
    join(home, '.bun', 'bin', 'claude'),
  ];
}

function isLaunchable(path: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    // Windows has no execute bit: what makes a file runnable there is its extension.
    if (platform === 'win32') return ['.exe', '.cmd'].includes(extname(path).toLowerCase());
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve an absolute path to the claude executable. An explicit path wins;
 * otherwise search PATH, then well-known install locations. We always spawn
 * by absolute path and never through a shell.
 */
export function locateClaude(
  explicit: string | null,
  pathEnv: string | undefined = process.env.PATH,
  platform: NodeJS.Platform = process.platform,
  env: Env = process.env,
): string | null {
  if (explicit) {
    if (!isAbsolute(explicit)) return null;
    return isLaunchable(explicit, platform) ? explicit : null;
  }
  for (const dir of (pathEnv ?? '').split(platform === 'win32' ? ';' : ':')) {
    if (!dir || !isAbsolute(dir)) continue;
    for (const name of names(platform)) {
      const candidate = join(dir, name);
      if (isLaunchable(candidate, platform)) return candidate;
    }
  }
  for (const candidate of knownLocations(platform, env)) if (isLaunchable(candidate, platform)) return candidate;
  return null;
}

export interface Launch {
  /** Absolute path of the program to start. */
  command: string;
  /** Arguments that go before Claude Code's own (the CLI script, when it runs on Node). */
  prefix: string[];
}

/**
 * How to start an installed Claude Code without a shell. Most installs are a
 * real executable. npm on Windows installs a `.cmd` wrapper instead, which
 * Node will not start without cmd.exe (and cmd.exe would mangle the system
 * prompt's quotes and newlines), so the wrapper is read for the file it runs:
 * a native `.exe`, or the package's JavaScript entry run on Node, exactly as
 * the wrapper itself would. Returns null for a wrapper it cannot follow.
 */
export function launchFor(binary: string, nodePath: string = process.execPath): Launch | null {
  if (!/\.(cmd|bat)$/i.test(binary)) return { command: binary, prefix: [] };
  let text: string;
  try {
    text = readFileSync(binary, 'utf8');
  } catch {
    return null;
  }
  // npm writes "%dp0%\node_modules\…\cli.js", pnpm and older npm "%~dp0\…".
  const targets = [...text.matchAll(/"%~?dp0%?\\([^"%]+)"/gi)].map((m) => m[1]!).filter((t) => !/^node(\.exe)?$/i.test(t));
  const target = targets.at(-1);
  if (!target) return null;
  const here = dirname(binary);
  const script = join(here, ...target.split('\\').filter(Boolean));
  if (!existsSync(script)) return null;
  if (/\.exe$/i.test(script)) return { command: script, prefix: [] };
  if (/\.[cm]?js$/i.test(script)) {
    const bundled = join(here, 'node.exe');
    return { command: existsSync(bundled) ? bundled : nodePath, prefix: [script] };
  }
  return null;
}
