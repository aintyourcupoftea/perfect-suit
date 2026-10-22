#!/usr/bin/env node
/**
 * One-command launcher: `npm start`.
 *  1. checks Node,
 *  2. (re)builds the interface when its sources changed,
 *  3. reuses an already-running Perfect Suit instead of starting a second one,
 *  4. starts the local server in this process (Ctrl+C stops everything),
 *  5. opens the app in your browser once it is ready.
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { foreignPackages } from './install-check.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PERFECT_SUIT_PORT ?? 7848);
const url = `http://127.0.0.1:${port}`;

const [major] = process.versions.node.split('.').map(Number);
if (major < 24) {
  console.error(`Perfect Suit needs Node.js 24 or newer (you have ${process.versions.node}). Install the LTS version from https://nodejs.org, then start Perfect Suit again.`);
  process.exit(1);
}
if (!existsSync(join(root, 'node_modules'))) {
  console.error('Dependencies are not installed yet. Run `npm install` once in this folder, then `npm start`.');
  process.exit(1);
}
const foreign = foreignPackages(root);
if (foreign.length) {
  console.error(
    `The installed packages were set up on a different kind of computer (${foreign.slice(0, 3).join(', ')}).\n` +
      'Delete the node_modules folder and run `npm install` once here, then `npm start`. (The launcher for your system does this for you.)',
  );
  process.exit(1);
}

function newestMtime(dir) {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestMtime(p) : statSync(p).mtimeMs);
  }
  return newest;
}

async function healthy() {
  try {
    const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1200) });
    return (await res.json()).app === 'perfect-suit';
  } catch {
    return false;
  }
}

function openBrowser() {
  if (process.env.PERFECT_SUIT_NO_OPEN === '1') return;
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer.exe' : 'xdg-open';
  try {
    // No browser opener (a server, a minimal Linux): the address printed above is enough.
    spawn(cmd, [url], { stdio: 'ignore', detached: true, windowsHide: true })
      .on('error', () => console.log(`  Open ${url} in your browser.`))
      .unref();
  } catch {
    console.log(`  Open ${url} in your browser.`);
  }
}

if (await healthy()) {
  console.log(`Perfect Suit is already running at ${url} — opening it.`);
  openBrowser();
  process.exit(0);
}

const built = join(root, 'dist', 'web', 'index.html');
const sourcesChanged = !existsSync(built) || Math.max(newestMtime(join(root, 'src', 'web')), newestMtime(join(root, 'src', 'shared'))) > statSync(built).mtimeMs;
if (sourcesChanged) {
  console.log('Building the interface (first run or after an update)…');
  const { build } = await import('vite');
  await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'warn' });
}

await import('../src/server/main.ts');

for (let i = 0; i < 60; i++) {
  if (await healthy()) {
    console.log(`\n  Perfect Suit is open at ${url}\n  Keep this window open while you use it. Press Ctrl+C to stop.\n`);
    openBrowser();
    break;
  }
  await new Promise((r) => setTimeout(r, 250));
}
