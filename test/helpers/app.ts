import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppConfig } from '../../src/server/config.ts';
import { createContext, type AppContext } from '../../src/server/context.ts';
import { buildApp } from '../../src/server/http/app.ts';
import { ScriptedAi } from './scripted-ai.ts';

export const PORT = 7848;
export const ORIGIN = `http://127.0.0.1:${PORT}`;
export const BROWSER = { host: `127.0.0.1:${PORT}`, origin: ORIGIN, 'x-perfect-suit': '1', 'sec-fetch-site': 'same-origin' };

export interface TestApp {
  app: FastifyInstance;
  ctx: AppContext;
  ai: ScriptedAi;
  dataDir: string;
  get(url: string): Promise<LightMyRequestResponse>;
  send(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown): Promise<LightMyRequestResponse>;
  upload(url: string, filename: string, data: Buffer, mime: string): Promise<LightMyRequestResponse>;
  idle(): Promise<void>;
  close(): Promise<void>;
}

export async function makeTestApp(opts: { ai?: ScriptedAi; dataDir?: string } = {}): Promise<TestApp> {
  const dataDir = opts.dataDir ?? mkdtempSync(join(tmpdir(), 'perfect-suit-test-'));
  const ai = opts.ai ?? new ScriptedAi();
  const config: AppConfig = { host: '127.0.0.1', port: PORT, dataDir, claudePath: null, webDistDir: null, logLevel: 'silent' };
  const quiet = { ...console, error: () => {}, warn: () => {}, log: () => {} } as Console;
  const ctx = createContext(config, { ai: () => ai, log: quiet });
  const app = await buildApp(ctx, { logger: false });
  return {
    app,
    ctx,
    ai,
    dataDir,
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
      await ctx.close();
      if (!opts.dataDir) rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
