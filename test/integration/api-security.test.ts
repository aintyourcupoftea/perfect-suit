import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/server/config.ts';
import { imageOnlyPdf } from '../fixtures/build.ts';
import { BROWSER, makeTestApp, ORIGIN, type TestApp } from '../helpers/app.ts';

describe('local server security', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await makeTestApp();
  });
  afterAll(async () => {
    await t.close();
  });

  const leaks = (body: string): boolean => /"stack"|\/Users\/|node_modules|at [A-Za-z]+ \(/.test(body);

  it('answers only requests addressed to loopback (DNS-rebinding defence)', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/health', headers: { host: 'evil.example.com:7848' } });
    expect(res.statusCode).toBe(421);
    expect((await t.app.inject({ method: 'GET', url: '/api/health', headers: { host: 'localhost:7848' } })).statusCode).toBe(200);
  });

  it('refuses state changes from other origins or without the app header', async () => {
    const base = { method: 'POST' as const, url: '/api/privacy/acknowledge' };
    expect((await t.app.inject({ ...base, headers: { host: BROWSER.host, 'x-perfect-suit': '1' } })).statusCode).toBe(403);
    expect((await t.app.inject({ ...base, headers: { host: BROWSER.host, origin: 'https://evil.example', 'x-perfect-suit': '1' } })).statusCode).toBe(403);
    expect((await t.app.inject({ ...base, headers: { host: BROWSER.host, origin: ORIGIN } })).statusCode).toBe(403);
    expect((await t.app.inject({ ...base, headers: { host: BROWSER.host, origin: ORIGIN, 'x-perfect-suit': '1', 'sec-fetch-site': 'cross-site' } })).statusCode).toBe(403);
    expect((await t.send('POST', '/api/privacy/acknowledge')).statusCode).toBe(200);
  });

  it('refuses cross-site reads of the API, e.g. download links planted elsewhere', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/applications', headers: { host: BROWSER.host, 'sec-fetch-site': 'cross-site' } });
    expect(res.statusCode).toBe(403);
  });

  it('sends defensive headers and never caches API responses', async () => {
    const res = await t.get('/api/health');
    expect(res.headers['content-security-policy']).toMatch(/default-src 'self'.*frame-ancestors 'none'/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.json()).toEqual({ ok: true, app: 'perfect-suit', version: '1.0.0' });
  });

  it('returns structured errors without stack traces or local paths', async () => {
    const bad = await t.send('POST', '/api/fittings', { source: 'text', text: 42 });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('INVALID_REQUEST');
    const missing = await t.get('/api/applications/00000000-0000-4000-8000-000000000000');
    expect(missing.statusCode).toBe(404);
    // Dot segments normalise out of /api entirely; nothing from the filesystem is ever served.
    const notUuid = await t.get('/api/applications/../../etc/passwd');
    expect(notUuid.statusCode).not.toBe(200);
    expect(notUuid.body).not.toMatch(/root:|nobody:/);
    const traversal = await t.get('/api/applications/%2e%2e%2f%2e%2e%2fetc%2fpasswd');
    expect([400, 404]).toContain(traversal.statusCode);
    const malformed = await t.app.inject({ method: 'POST', url: '/api/fittings', headers: { ...BROWSER, 'content-type': 'application/json' }, payload: '{"source": ' });
    expect(malformed.statusCode).toBe(400);
    for (const r of [bad, missing, notUuid, traversal, malformed]) expect(leaks(r.body)).toBe(false);
  });

  it('validates uploads by content and size', async () => {
    const unknown = await t.upload('/api/profile/resume', 'resume.pdf', Buffer.from([0, 1, 2, 3, 0, 255, 254]), 'application/pdf');
    expect(unknown.statusCode).toBe(415);
    const scanned = await t.upload('/api/profile/resume', 'scan.pdf', await imageOnlyPdf(), 'application/pdf');
    expect(scanned.statusCode).toBe(422);
    expect(scanned.json().error).toMatchObject({ code: 'RESUME_NO_TEXT' });
    const huge = await t.upload('/api/profile/resume', 'huge.pdf', Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(11 * 1024 * 1024, 32)]), 'application/pdf');
    expect(huge.statusCode).toBe(413);
    for (const r of [unknown, scanned, huge]) expect(leaks(r.body)).toBe(false);
  });

  it('requires an explicit phrase to clear history or delete everything', async () => {
    expect((await t.send('DELETE', '/api/applications', {})).statusCode).toBe(400);
    expect((await t.send('DELETE', '/api/data', { confirm: 'yes' })).statusCode).toBe(400);
  });

  it('refuses to bind to anything but loopback unless deliberately overridden', () => {
    expect(() => loadConfig({ PERFECT_SUIT_HOST: '0.0.0.0' } as NodeJS.ProcessEnv)).toThrow(/loopback/);
    expect(loadConfig({} as NodeJS.ProcessEnv).host).toBe('127.0.0.1');
  });
});
