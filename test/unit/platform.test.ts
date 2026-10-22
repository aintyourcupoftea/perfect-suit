import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeChildEnv } from '../../src/server/ai/claude-cli.ts';
import { toCliJsonSchema } from '../../src/server/ai/json-schema.ts';
import { launchFor, locateClaude } from '../../src/server/ai/locate.ts';
import { defaultDataDir } from '../../src/server/config.ts';
import * as jobPrompts from '../../src/server/jobs/prompts.ts';
import * as profilePrompts from '../../src/server/profile/prompts.ts';
import * as tailorPrompts from '../../src/server/tailoring/prompts.ts';
import * as job from '../../src/shared/job.ts';
import * as profile from '../../src/shared/profile.ts';
import * as tailoring from '../../src/shared/tailoring.ts';
import { foreignPackages } from '../../scripts/install-check.mjs';
import { npmCmdShim } from '../helpers/fake-claude.ts';

/* Windows behaviour is exercised here by passing the platform in; the paths are this machine's own. */

function dir(): string {
  return mkdtempSync(join(tmpdir(), 'platform-'));
}
function touch(path: string, text = ''): string {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text, { mode: 0o755 });
  return path;
}

describe('finding Claude Code', () => {
  it('on Windows, takes claude.exe or claude.cmd from PATH and never the extensionless bash script', () => {
    const npm = dir();
    touch(join(npm, 'claude')); // what npm writes for Git Bash
    const shim = touch(join(npm, 'claude.cmd'));
    const native = dir();
    const exe = touch(join(native, 'claude.exe'));
    expect(locateClaude(null, npm, 'win32', {})).toBe(shim);
    expect(locateClaude(null, `${native};${npm}`, 'win32', {})).toBe(exe);
    // Within one folder the real executable wins over the wrapper.
    touch(join(npm, 'claude.exe'));
    expect(locateClaude(null, npm, 'win32', {})).toBe(join(npm, 'claude.exe'));
  });

  it('on Windows, finds the native installer’s claude.exe under the user profile', () => {
    const profileDir = dir();
    const exe = touch(join(profileDir, '.local', 'bin', 'claude.exe'));
    expect(locateClaude(null, '', 'win32', { USERPROFILE: profileDir, LOCALAPPDATA: dir(), APPDATA: dir() })).toBe(exe);
  });

  it('on Windows, accepts an explicit path only to a program it can start', () => {
    const d = dir();
    expect(locateClaude(touch(join(d, 'claude.exe')), '', 'win32', {})).toBe(join(d, 'claude.exe'));
    expect(locateClaude(touch(join(d, 'claude.ps1')), '', 'win32', {})).toBeNull();
    expect(locateClaude('claude.exe', '', 'win32', {})).toBeNull();
  });

  // A Windows temp folder ("C:\…") cannot sit in a ":"-separated PATH, so this one runs elsewhere only.
  it.skipIf(process.platform === 'win32')('elsewhere, keeps using PATH with ":" and the executable bit', () => {
    const d = dir();
    const bin = touch(join(d, 'claude'));
    expect(locateClaude(null, `/nonexistent:${d}`, 'linux', {})).toBe(bin);
  });
});

describe('starting Claude Code without a shell', () => {
  it('starts a real executable as it is', () => {
    expect(launchFor('/usr/local/bin/claude')).toEqual({ command: '/usr/local/bin/claude', prefix: [] });
    expect(launchFor('C:\\Users\\a\\.local\\bin\\claude.exe')).toEqual({ command: 'C:\\Users\\a\\.local\\bin\\claude.exe', prefix: [] });
  });

  it('follows an npm .cmd wrapper to the JavaScript entry and runs it on Node', () => {
    const npm = dir();
    const script = touch(join(npm, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js'));
    const shim = touch(join(npm, 'claude.cmd'), npmCmdShim('node_modules\\@anthropic-ai\\claude-code\\cli.js'));
    expect(launchFor(shim, '/path/to/node')).toEqual({ command: '/path/to/node', prefix: [script] });
    // A Node bundled next to the wrapper is preferred, as the wrapper itself would.
    const bundled = touch(join(npm, 'node.exe'));
    expect(launchFor(shim, '/path/to/node')).toEqual({ command: bundled, prefix: [script] });
  });

  it('follows a wrapper around a native claude.exe, and pnpm’s "%~dp0" form with "..", directly', () => {
    const npm = dir();
    const exe = touch(join(npm, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'));
    const shim = touch(join(npm, 'claude.cmd'), '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n');
    expect(launchFor(shim)).toEqual({ command: exe, prefix: [] });

    const root = dir();
    const script = touch(join(root, '@anthropic-ai', 'claude-code', 'cli.js'));
    const pnpm = touch(
      join(root, '.bin', 'claude.CMD'),
      '@SETLOCAL\r\n@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\..\\@anthropic-ai\\claude-code\\cli.js" %*\r\n) ELSE (\r\n  node  "%~dp0\\..\\@anthropic-ai\\claude-code\\cli.js" %*\r\n)\r\n',
    );
    expect(launchFor(pnpm, '/path/to/node')).toEqual({ command: '/path/to/node', prefix: [script] });
  });

  it('gives up on a wrapper it cannot follow instead of reaching for cmd.exe', () => {
    const d = dir();
    expect(launchFor(touch(join(d, 'claude.cmd'), '@echo off\r\npowershell -File claude.ps1 %*\r\n'))).toBeNull();
    expect(launchFor(touch(join(d, 'gone.cmd'), npmCmdShim('node_modules\\missing\\cli.js')))).toBeNull();
  });
});

describe('the Claude Code environment', () => {
  const parent = {
    Path: 'C:\\Windows\\system32;C:\\Users\\a\\AppData\\Roaming\\npm;C:\\secret-tools',
    SystemRoot: 'C:\\Windows',
    USERPROFILE: 'C:\\Users\\a',
    APPDATA: 'C:\\Users\\a\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local',
    TEMP: 'C:\\Users\\a\\AppData\\Local\\Temp',
    pathext: '.COM;.EXE;.BAT;.CMD',
    CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Program Files\\Git\\bin\\bash.exe',
    ANTHROPIC_API_KEY: 'sk-ant-never',
    ANTHROPIC_BASE_URL: 'https://proxy.example',
    AWS_SECRET_ACCESS_KEY: 'never',
    CLAUDECODE: '1',
  };

  it('on Windows, passes what programs and the sign-in need, and no keys', () => {
    const env = claudeChildEnv({ command: 'C:\\Users\\a\\.local\\bin\\claude.exe', prefix: [] }, 'win32', parent);
    expect(env).toMatchObject({
      SystemRoot: 'C:\\Windows',
      USERPROFILE: 'C:\\Users\\a',
      APPDATA: 'C:\\Users\\a\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local',
      TEMP: 'C:\\Users\\a\\AppData\\Local\\Temp',
      PATHEXT: '.COM;.EXE;.BAT;.CMD',
      CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Program Files\\Git\\bin\\bash.exe',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    });
    expect(env.PATH!.split(';')).toEqual([
      'C:\\Users\\a\\.local\\bin',
      'C:\\Windows\\System32',
      'C:\\Windows',
      'C:\\Windows\\System32\\Wbem',
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0',
    ]);
    for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'AWS_SECRET_ACCESS_KEY', 'CLAUDECODE', 'Path', 'pathext']) expect(env[k]).toBeUndefined();
  });

  it('when Claude Code runs on Node through an npm wrapper, Node’s own folder leads PATH', () => {
    const env = claudeChildEnv({ command: 'C:\\Program Files\\nodejs\\node.exe', prefix: ['C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js'] }, 'win32', parent);
    expect(env.PATH!.split(';')[0]).toBe('C:\\Program Files\\nodejs');
  });

  it('elsewhere, keeps the allowlist it always had', () => {
    const env = claudeChildEnv({ command: '/opt/homebrew/bin/claude', prefix: [] }, 'darwin', { HOME: '/Users/a', USER: 'a', TMPDIR: '/tmp/x', ANTHROPIC_API_KEY: 'sk' });
    expect(Object.keys(env).sort()).toEqual(['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'DISABLE_AUTOUPDATER', 'HOME', 'LANG', 'LOGNAME', 'NO_COLOR', 'PATH', 'TERM', 'TMPDIR', 'USER']);
    expect(env.PATH).toBe('/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin');
  });
});

describe('where data lives', () => {
  it('uses each system’s own private app-data folder', () => {
    expect(defaultDataDir('darwin', {}, '/Users/a')).toBe(join('/Users/a', 'Library', 'Application Support', 'Perfect Suit'));
    expect(defaultDataDir('win32', { LOCALAPPDATA: 'L' }, 'H')).toBe(join('L', 'Perfect Suit'));
    expect(defaultDataDir('win32', {}, 'H')).toBe(join('H', 'AppData', 'Local', 'Perfect Suit'));
    expect(defaultDataDir('linux', { XDG_DATA_HOME: '/x' }, '/home/a')).toBe(join('/x', 'perfect-suit'));
    expect(defaultDataDir('linux', {}, '/home/a')).toBe(join('/home/a', '.local', 'share', 'perfect-suit'));
  });
});

describe('the Windows command line', () => {
  it('keeps the largest system prompt and schema well under Windows’ 32,767-character limit', () => {
    const schemas = [tailoring, profile, job]
      .flatMap((m) => Object.values(m))
      .filter((v): v is Parameters<typeof toCliJsonSchema>[0] => typeof v === 'object' && v !== null && 'safeParse' in v)
      .map((s) => {
        try {
          return JSON.stringify(toCliJsonSchema(s));
        } catch {
          return '';
        }
      });
    const systems = [tailorPrompts, profilePrompts, jobPrompts].flatMap((m) => Object.entries(m)).filter(([k, v]) => k.endsWith('_SYSTEM') && typeof v === 'string').map(([, v]) => v as string);
    // Quoting for CreateProcess: surrounding quotes plus an escape for every quote and backslash, at worst.
    const quoted = (arg: string): number => arg.length + 2 + (arg.match(/["\\]/g)?.length ?? 0);
    const longest = (list: string[]): number => Math.max(...list.map(quoted));
    expect(longest(schemas)).toBeGreaterThan(5000); // the measurement found the real schemas
    expect(longest(systems)).toBeGreaterThan(2000);
    const fixedArgs = 400 + 260; // the other flags, and a long path to the program
    expect(longest(schemas) + longest(systems) + fixedArgs).toBeLessThan(30_000);
  });
});

describe('a folder copied between computers', () => {
  it('spots packages installed for another system or processor', () => {
    const root = dir();
    const pkg = (name: string, extra: object): void => {
      touch(join(root, 'node_modules', name, 'package.json'), JSON.stringify({ name, ...extra }));
    };
    pkg('@rolldown/binding-darwin-arm64', { os: ['darwin'], cpu: ['arm64'] });
    pkg('fsevents', { os: ['darwin'] });
    pkg('@rolldown/binding-win32-x64-msvc', { os: ['win32'], cpu: ['x64'] });
    pkg('not-on-windows', { os: ['!win32'] });
    pkg('plain', {});
    expect(foreignPackages(root, 'win32', 'x64').sort()).toEqual(['@rolldown/binding-darwin-arm64', 'fsevents', 'not-on-windows']);
    expect(foreignPackages(root, 'darwin', 'arm64').sort()).toEqual(['@rolldown/binding-win32-x64-msvc']);
    expect(foreignPackages(root, 'linux', 'arm64').sort()).toEqual(['@rolldown/binding-darwin-arm64', '@rolldown/binding-win32-x64-msvc', 'fsevents']);
    expect(foreignPackages(dir())).toEqual([]);
  });
});
