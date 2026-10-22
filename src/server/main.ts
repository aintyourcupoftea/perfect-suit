import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_VERSION, displayPath, loadConfig } from './config.ts';
import { buildApp } from './http/app.ts';
import { Workspaces } from './workspaces.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const config = loadConfig();
const dist = resolve(root, 'dist', 'web');
config.webDistDir = existsSync(dist) ? dist : null;
const devOrigin = process.env.PERFECT_SUIT_DEV_ORIGIN;

async function alreadyRunning(): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${config.port}/api/health`, { signal: AbortSignal.timeout(1500) });
    const body = (await res.json()) as { app?: string };
    return body.app === 'perfect-suit';
  } catch {
    return false;
  }
}

if (await alreadyRunning()) {
  console.log(`Perfect Suit is already running at http://127.0.0.1:${config.port}`);
  process.exit(0);
}

const workspaces = new Workspaces(config);
const app = await buildApp(workspaces, { extraOrigins: devOrigin ? [devOrigin] : [] });

// Registered before the server listens, so stopping it at any moment (even mid-start) closes the database cleanly.
let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  app.log.info({ signal }, 'shutting down');
  const force = setTimeout(() => process.exit(1), 8000);
  force.unref();
  try {
    await app.close();
    await workspaces.close(); // cancels operations and stops any Claude Code subprocess
  } finally {
    process.exit(0);
  }
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGHUP', () => void shutdown('SIGHUP')); // also sent on Windows when the console window is closed
process.on('SIGBREAK', () => void shutdown('SIGBREAK')); // Ctrl+Break on Windows
// A stray rejected promise is logged; a truly unexpected exception shuts down cleanly
// (stopping any Claude Code subprocess) instead of leaving a half-working server.
process.on('unhandledRejection', (err) => app.log.error({ err }, 'unhandled rejection'));
process.on('uncaughtException', (err) => {
  app.log.fatal({ err }, 'unexpected error — shutting down');
  void shutdown('uncaughtException');
});

try {
  await app.listen({ host: config.host, port: config.port });
} catch (err) {
  const code = (err as NodeJS.ErrnoException).code;
  console.error(
    code === 'EADDRINUSE'
      ? `Port ${config.port} is used by another program. Set the PERFECT_SUIT_PORT environment variable to another port (1024-65535) and start again.`
      : `Could not start the server: ${(err as Error).message}`,
  );
  await workspaces.close();
  process.exit(1);
}

const status = await workspaces.ctx.ai.status({ refresh: true });
app.log.info(
  {
    version: APP_VERSION,
    url: `http://127.0.0.1:${config.port}`,
    dataDir: displayPath(config.dataDir),
    claude: status.installed ? `${status.version} (${status.loggedIn ? `signed in: ${status.authMethod}` : 'not signed in'})` : 'not found',
    ui: config.webDistDir ? 'built' : 'not built (run npm run build)',
  },
  'Perfect Suit is ready',
);
