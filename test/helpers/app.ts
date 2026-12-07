import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppConfig } from '../../src/server/config.ts';
import type { AppContext } from '../../src/server/context.ts';
import { buildApp } from '../../src/server/http/app.ts';
import { Workspaces } from '../../src/server/workspaces.ts';
import { ScriptedAi } from './scripted-ai.ts';

export const PORT = 7848;
export const ORIGIN = `http://127.0.0.1:${PORT}`;
export const BROWSER = { host: `127.0.0.1:${PORT}`, origin: ORIGIN, 'x-perfect-suit': '1', 'sec-fetch-site': 'same-origin' };

export interface TestApp {
  app: FastifyInstance;
  /** The active profile's context. */
  ctx: AppContext;
  workspaces: Workspaces;
  ai: ScriptedAi;
  dataDir: string;
  /** Stand-ins for ~/Documents/Perfect Suit and ~/Downloads: tests never touch the real ones. */
  suitsDir: string;
  downloadsDir: string;
  /** Every folder the app asked the file manager to open. */
  launched: Array<{ command: string; args: string[] }>;
  get(url: string): Promise<LightMyRequestResponse>;
  send(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown): Promise<LightMyRequestResponse>;
  upload(url: string, filename: string, data: Buffer, mime: string): Promise<LightMyRequestResponse>;
  idle(): Promise<void>;
  close(): Promise<void>;
}

export async function makeTestApp(opts: { ai?: ScriptedAi; dataDir?: string; maxParallel?: number } = {}): Promise<TestApp> {
  const dataDir = opts.dataDir ?? mkdtempSync(join(tmpdir(), 'perfect-suit-test-'));
  const ai = opts.ai ?? new ScriptedAi();
  const home = mkdtempSync(join(tmpdir(), 'perfect-suit-home-'));
  const suitsDir = join(home, 'Documents', 'Perfect Suit');
  const downloadsDir = join(home, 'Downloads');
  const config: AppConfig = { host: '127.0.0.1', port: PORT, dataDir, claudePath: null, webDistDir: null, logLevel: 'silent', maxParallel: opts.maxParallel, suitsDir, downloadsDir };
  const quiet = { ...console, error: () => {}, warn: () => {}, log: () => {} } as Console;
  const launched: TestApp['launched'] = [];
  const workspaces = new Workspaces(config, { ai: () => ai, log: quiet, launch: (command, args) => void launched.push({ command, args }) });
  const ctx = workspaces.ctx;
  const app = await buildApp(workspaces, { logger: false });
  return {
    app,
    ctx,
    workspaces,
    ai,
    dataDir,
    suitsDir,
    downloadsDir,
    launched,
    get: (url) => app.inject({ method: 'GET', url, headers: BROWSER }),
    send: (method, url, body) =>
      app.inject({ method, url, headers: { ...BROWSER, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, payload: body === undefined ? undefined : JSON.stringify(body) }),
    upload: (url, filename, data, mime) => {
      const boundary = '----perfectsuit' + Math.random().toString(16).slice(2);
      const payload = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`),
        data,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      return app.inject({ method: 'POST', url, headers: { ...BROWSER, 'content-type': `multipart/form-data; boundary=${boundary}` }, payload });
    },
    idle: () => ctx.operations.idle(),
    async close() {
      await app.close();
      await workspaces.close();
      if (!opts.dataDir) rmSync(dataDir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    },
  };
}
