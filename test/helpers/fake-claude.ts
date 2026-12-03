import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * A stand-in `claude` executable for exercising the real subprocess path
 * (spawn, stdin, exit codes, kill escalation) without calling Anthropic.
 * Behaviour is chosen with FAKE_CLAUDE_SCENARIO; every invocation appends its
 * argv, cwd and environment to FAKE_CLAUDE_RECORD for assertions.
 */
const SCRIPT = String.raw`
const fs = require('node:fs');
const args = process.argv.slice(2);
const scenario = process.env.FAKE_CLAUDE_SCENARIO || 'ok';
const record = process.env.FAKE_CLAUDE_RECORD;
let stdin = '';
const finish = () => {
  if (record) fs.appendFileSync(record, JSON.stringify({ args, cwd: process.cwd(), env: process.env, stdinLength: stdin.length, stdinHead: stdin.slice(0, 200) }) + '\n');
  if (args[0] === '--version') { process.stdout.write('2.1.306 (Claude Code)\n'); return; }
  if (args[0] === 'auth') {
    const loggedIn = scenario !== 'not-logged-in';
    const method = scenario === 'api-key' ? 'api_key' : loggedIn ? 'claude.ai' : 'none';
    process.stdout.write(JSON.stringify({ loggedIn, authMethod: method, apiProvider: 'firstParty', subscriptionType: loggedIn && method === 'claude.ai' ? 'pro' : undefined }));
    process.exitCode = loggedIn ? 0 : 1;
    return;
  }
  const envelope = (extra) => JSON.stringify(Object.assign({ type: 'result', subtype: 'success', is_error: false, num_turns: 2, duration_ms: 12, result: '', session_id: 's', total_cost_usd: 0.001, usage: { output_tokens: 42 }, modelUsage: { 'claude-sonnet-test': {} } }, extra));
  switch (scenario) {
    case 'ok': {
      const out = process.env.FAKE_CLAUDE_OUTPUT ? JSON.parse(fs.readFileSync(process.env.FAKE_CLAUDE_OUTPUT, 'utf8')) : { status: 'ready', note: 'five words about tailoring suits' };
      process.stdout.write(envelope({ structured_output: out, result: JSON.stringify(out) }));
      return;
    }
    case 'slow': {
      // Takes a while, and says when it began and ended so a test can see which calls overlapped.
      const out = { status: 'ready', note: 'took a moment' };
      if (record) fs.appendFileSync(record, JSON.stringify({ mark: 'began', pid: process.pid, at: Date.now() }) + '\n');
      setTimeout(() => {
        if (record) fs.appendFileSync(record, JSON.stringify({ mark: 'ended', pid: process.pid, at: Date.now() }) + '\n');
        process.stdout.write(envelope({ structured_output: out }));
      }, Number(process.env.FAKE_CLAUDE_DELAY || 400));
      return;
    }
    case 'not-logged-in':
      process.stdout.write(envelope({ is_error: true, terminal_reason: 'api_error', result: 'Not logged in · Please run /login' }));
      process.exitCode = 1;
      return;
    case 'usage-limit':
      process.stdout.write(envelope({ is_error: true, result: 'Claude AI usage limit reached. Your limit will reset at 7pm.' }));
      process.exitCode = 1;
      return;
    case 'bad-json':
      process.stdout.write('this is not json at all');
      return;
    case 'no-structured':
      process.stdout.write(envelope({ result: 'I cannot help with that.' }));
      return;
    case 'retries-exhausted':
      process.stdout.write(envelope({ subtype: 'error_max_structured_output_retries', is_error: true }));
      process.exitCode = 1;
      return;
    case 'invalid-then-ok': {
      const counter = process.env.FAKE_CLAUDE_COUNTER;
      const n = counter && fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0;
      if (counter) fs.writeFileSync(counter, String(n + 1));
      const out = n === 0 ? { status: 'nope' } : { status: 'ready', note: 'fixed on the second attempt' };
      process.stdout.write(envelope({ structured_output: out }));
      return;
    }
    case 'crash':
      process.stderr.write('segfault-ish failure');
      process.exitCode = 2;
      return;
    default:
      process.stdout.write(envelope({ structured_output: {} }));
  }
};
if (scenario === 'hang' && args[0] !== '--version' && args[0] !== 'auth') {
  process.on('SIGINT', () => { if (record) fs.appendFileSync(record, JSON.stringify({ signal: 'SIGINT' }) + '\n'); });
  process.stdin.resume();
  setInterval(() => {}, 1000);
} else {
  process.stdin.on('data', (d) => (stdin += d));
  process.stdin.on('end', finish);
  if (process.stdin.isTTY || args[0] === '--version' || args[0] === 'auth') { process.stdin.pause(); finish(); }
}
`;

/** The `.cmd` wrapper npm writes on Windows for a package's JavaScript entry (cmd-shim). */
export function npmCmdShim(target: string): string {
  return [
    '@ECHO off',
    'GOTO start',
    ':find_dp0',
    'SET dp0=%~dp0',
    'EXIT /b',
    ':start',
    'SETLOCAL',
    'CALL :find_dp0',
    '',
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ') ELSE (',
    '  SET "_prog=node"',
    '  SET PATHEXT=%PATHEXT:;.JS;=;%',
    ')',
    '',
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*`,
    '',
  ].join('\r\n');
}

export function createFakeClaude(): { binary: string; dir: string; record: string } {
  const dir = mkdtempSync(join(tmpdir(), 'fake-claude-'));
  if (process.platform === 'win32') {
    // As npm installs Claude Code on Windows: a .cmd wrapper around a JavaScript entry, which the app follows without a shell.
    mkdirSync(join(dir, 'node_modules', 'fake-claude'), { recursive: true });
    writeFileSync(join(dir, 'node_modules', 'fake-claude', 'cli.js'), SCRIPT);
    const binary = join(dir, 'claude.cmd');
    writeFileSync(binary, npmCmdShim('node_modules\\fake-claude\\cli.js'));
    return { binary, dir, record: join(dir, 'record.jsonl') };
  }
  const binary = join(dir, 'claude');
  writeFileSync(binary, `#!${process.execPath}\n${SCRIPT}`);
  chmodSync(binary, 0o755);
  return { binary, dir, record: join(dir, 'record.jsonl') };
}
