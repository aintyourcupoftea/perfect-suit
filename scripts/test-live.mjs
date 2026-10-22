#!/usr/bin/env node
// `npm run test:live`: the tests that call your real Claude Code, on any system.
// Sets the opt-in variable (which `VAR=1 command` syntax can't do on Windows) and runs vitest.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const run = spawnSync(process.execPath, [resolve(root, 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'test/live'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, PERFECT_SUIT_LIVE_TESTS: '1' },
});
process.exit(run.status ?? 1);
