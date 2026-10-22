#!/usr/bin/env node
/**
 * Installed packages are built for one kind of computer: a few carry native
 * code for one system and processor (the interface build tools, for example).
 * A Perfect Suit folder copied from a Mac to Windows or Linux, or the other
 * way, brings the wrong ones along. This finds them by reading each package's
 * own `os` and `cpu` fields, so the launchers can reinstall.
 *
 * Run directly: exit code 0 when the packages suit this computer (or none are
 * installed yet), 3 when they were installed for another one.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** npm's rule: a list of allowed values, or "!value" entries that exclude. */
function allows(list, value) {
  if (!Array.isArray(list) || list.length === 0) return true;
  if (list.includes(`!${value}`)) return false;
  const positive = list.filter((v) => !v.startsWith('!'));
  return positive.length === 0 || positive.includes(value);
}

/** Names of installed packages that cannot run on this system and processor. */
export function foreignPackages(root, platform = process.platform, arch = process.arch) {
  const out = [];
  const visit = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (name.startsWith('.')) continue;
      const path = join(dir, name);
      if (name.startsWith('@')) {
        visit(path);
        continue;
      }
      try {
        const pkg = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'));
        if (!allows(pkg.os, platform) || !allows(pkg.cpu, arch)) out.push(pkg.name ?? name);
      } catch {
        /* not a package */
      }
    }
  };
  visit(join(root, 'node_modules'));
  return out;
}

// Run directly (by name, so a symlinked or mapped project folder still counts).
if (process.argv[1] && basename(process.argv[1]) === 'install-check.mjs') {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const foreign = foreignPackages(root);
  if (foreign.length) {
    console.log(`The installed packages were set up on a different kind of computer (${foreign.slice(0, 3).join(', ')}).`);
    process.exit(3);
  }
}
