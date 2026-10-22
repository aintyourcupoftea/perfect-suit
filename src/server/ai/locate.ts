import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

/** Places Claude Code is commonly installed when it is not on the server's PATH. */
function knownLocations(): string[] {
  const home = homedir();
  return [
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    join(home, '.local', 'bin', 'claude'),
    join(home, '.claude', 'local', 'claude'),
    join(home, '.npm-global', 'bin', 'claude'),
    join(home, '.bun', 'bin', 'claude'),
  ];
}

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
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
export function locateClaude(explicit: string | null, pathEnv: string | undefined = process.env.PATH): string | null {
  if (explicit) {
    if (!isAbsolute(explicit)) return null;
    return isExecutableFile(explicit) ? explicit : null;
  }
  for (const dir of (pathEnv ?? '').split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const candidate = join(dir, 'claude');
    if (isExecutableFile(candidate)) return candidate;
  }
  for (const candidate of knownLocations()) if (isExecutableFile(candidate)) return candidate;
  return null;
}
