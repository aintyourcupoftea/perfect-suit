#!/usr/bin/env node
// Start Perfect Suit through this system's double-click launcher, check that it answers, then stop it.
// CI runs this on each system. usage: node scripts/dev/smoke.mjs  (honours PERFECT_SUIT_PORT / PERFECT_SUIT_DATA_DIR)
import { spawn, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const base = `http://127.0.0.1:${process.env.PERFECT_SUIT_PORT ?? '7848'}`;
const win = process.platform === 'win32';
// cmd.exe needs the quoted file name passed verbatim ("/s /c" strips the outer pair), as Node's own shell mode does.
const [command, args, extra] = win
  ? ['cmd.exe', ['/d', '/s', '/c', '""Perfect Suit.cmd""'], { windowsVerbatimArguments: true }]
  : process.platform === 'darwin'
    ? ['zsh', ['Perfect Suit.command'], {}]
    : ['bash', ['Perfect Suit.sh'], {}];
const child = spawn(command, args, {
  cwd: root,
  env: { ...process.env, PERFECT_SUIT_NO_OPEN: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: !win,
  windowsHide: true,
  ...extra,
});
let log = '';
let exited = null;
child.stdout.on('data', (d) => (log += d));
child.stderr.on('data', (d) => (log += d));
child.on('exit', (code) => (exited = code));

function stop() {
  if (win) spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
  else {
    try {
      process.kill(-child.pid, 'SIGINT');
    } catch {
      /* already gone */
    }
  }
}
function fail(message) {
  console.error(`FAIL: ${message}\n--- launcher output ---\n${log}`);
  stop();
  process.exit(1);
}
const get = async (path) => {
  const res = await fetch(base + path, { signal: AbortSignal.timeout(5000) });
  return path === '/' ? res.text() : res.json();
};

let up = false;
for (let i = 0; i < 360 && !up; i++) {
  if (exited !== null) fail(`the launcher exited early (code ${exited})`);
  try {
    up = (await get('/api/health')).app === 'perfect-suit';
  } catch {
    await new Promise((r) => setTimeout(r, 500));
  }
}
if (!up) fail('the app did not answer within three minutes');
const status = await get('/api/system/status');
const page = await get('/');
if (!page.includes('<title>The Perfect Suit</title>')) fail('the interface was not served');
if (!status.ai || !Array.isArray(status.ai.problems)) fail('the AI status was not reported');
console.log(
  `OK on ${process.platform}-${process.arch}, Node ${process.versions.node}: launcher started the app; data folder ${status.storage.dataDir}; ` +
    `Claude Code ${status.ai.installed ? `found (${status.ai.version})` : `not found (${status.ai.problems.map((p) => p.message).join(' ')})`}`,
);
stop();
process.exit(0);
