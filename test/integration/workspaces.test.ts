import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createContext } from '../../src/server/context.ts';
import type { FittingSummary, OperationView, SystemStatus, WorkspaceView } from '../../src/web/lib/api.ts';
import { JOB_TEXT, resumePdf } from '../fixtures/build.ts';
import { BROWSER, makeTestApp, type TestApp } from '../helpers/app.ts';
import { ScriptedAi } from '../helpers/scripted-ai.ts';

/* Profiles are called workspaces on the server: one folder, database and set of files each. */

const quiet = { ...console, error: () => {}, warn: () => {}, log: () => {} } as Console;

async function status(t: TestApp): Promise<SystemStatus> {
  return (await t.get('/api/system/status')).json() as SystemStatus;
}

async function list(t: TestApp): Promise<WorkspaceView[]> {
  return ((await t.get('/api/workspaces')).json() as { workspaces: WorkspaceView[] }).workspaces;
}

/** Accept the notice, upload the fixture resume and measure one job. */
async function setUp(t: TestApp): Promise<void> {
  expect((await t.send('POST', '/api/privacy/acknowledge')).statusCode).toBe(200);
  expect((await t.upload('/api/profile/resume', 'Jordan Reyes.pdf', await resumePdf(), 'application/pdf')).statusCode).toBe(200);
  await t.idle();
  expect((await t.send('POST', '/api/fittings', { source: 'text', text: JOB_TEXT })).statusCode).toBe(200);
  await t.idle();
}

describe('profiles', () => {
  let t: TestApp;
  let first: WorkspaceView;
  let second: WorkspaceView;

  beforeAll(async () => {
    t = await makeTestApp();
  });
  afterAll(async () => {
    await t.close();
  });

  it('starts with one profile kept in the data folder itself, named from the resume once it is read', async () => {
    const before = await status(t);
    expect(before.workspace).toMatchObject({ name: 'My profile', active: true, count: 1 });
    expect(before.storage!.profileDir).toBe(before.storage!.dataDir);
    await setUp(t);
    first = (await status(t)).workspace;
    expect(first.name).toBe('Jordan');
    expect(existsSync(join(t.dataDir, 'perfect-suit.db'))).toBe(true);
    expect(JSON.parse(readFileSync(join(t.dataDir, 'workspaces.json'), 'utf8')).workspaces[0]).toMatchObject({ id: first.id, name: 'Jordan', home: 'root' });
  });

  it('forgets the name when the only profile’s data is deleted, and takes it from the next resume', async () => {
    expect((await t.send('DELETE', '/api/data', { confirm: 'DELETE ALL MY DATA' })).statusCode).toBe(200);
    expect((await status(t)).workspace).toMatchObject({ id: first.id, name: 'My profile' });
    await setUp(t);
    expect((await status(t)).workspace.name).toBe('Jordan');
  });

  it('creates a profile that starts empty, with the way of working but not the consent or billing choices', async () => {
    expect((await t.send('PATCH', '/api/settings', { gapThreshold: 25, model: 'opus', allowPaidUsage: true })).statusCode).toBe(200);
    const res = await t.send('POST', '/api/workspaces', { name: '  Priya  ', activate: true });
    expect(res.statusCode).toBe(200);
    second = res.json() as WorkspaceView;
    expect(second).toMatchObject({ name: 'Priya', active: true });

    const now = await status(t);
    expect(now.workspace).toMatchObject({ id: second.id, count: 2 });
    expect(now.profile.hasProfile).toBe(false);
    expect(now.privacy.acknowledged).toBe(false);
    expect(now.storage!.profileDir).toContain(join('workspaces', second.id));
    expect((await t.get('/api/fittings')).json()).toEqual([]);
    expect((await t.get('/api/applications')).json()).toEqual([]);
    expect((await t.get('/api/settings')).json()).toMatchObject({ gapThreshold: 25, model: 'opus', allowPaidUsage: false, activeProfileVersionId: null });
  });

  it('keeps each profile’s resumes, analyses and files apart', async () => {
    const before = (await t.get('/api/fittings')).json() as FittingSummary[];
    expect(before).toHaveLength(0);
    // Priya's own data goes to her folder only.
    expect((await t.send('POST', '/api/privacy/acknowledge')).statusCode).toBe(200);
    expect((await t.upload('/api/profile/resume', 'priya.pdf', await resumePdf(), 'application/pdf')).statusCode).toBe(200);
    await t.idle();
    expect(readdirSync(join(t.dataDir, 'workspaces', second.id, 'uploads'))).toHaveLength(1);
    expect(readdirSync(join(t.dataDir, 'uploads'))).toHaveLength(1);

    expect((await t.send('POST', `/api/workspaces/${first.id}/activate`)).statusCode).toBe(200);
    const back = await status(t);
    expect(back.workspace.id).toBe(first.id);
    expect(back.profile.ready).toBe(true);
    expect((await t.get('/api/fittings')).json()).toHaveLength(1);
    expect((await t.get('/api/settings')).json()).toMatchObject({ allowPaidUsage: true });
  });

  it('refuses to switch while Claude is working for the active profile', async () => {
    t.ai.delayMs = 60_000;
    try {
      const res = await t.send('POST', '/api/fittings', { source: 'text', text: `${JOB_TEXT}\nAlso: on-call one week in six.` });
      const op = res.json().operation as OperationView;
      const blocked = await t.send('POST', `/api/workspaces/${second.id}/activate`);
      expect(blocked.statusCode).toBe(409);
      expect(blocked.json().error.code).toBe('BUSY');
      expect((await t.send('POST', '/api/workspaces', { name: 'Sam', activate: true })).statusCode).toBe(409);
      expect((await list(t)).map((w) => w.name)).toEqual(['Jordan', 'Priya']);
      await t.send('POST', `/api/operations/${op.id}/cancel`);
      await t.idle();
    } finally {
      t.ai.delayMs = 0;
    }
    expect((await status(t)).workspace.id).toBe(first.id);
  });

  it('refuses requests sent for a profile that is no longer active', async () => {
    const stale = await t.app.inject({ method: 'GET', url: '/api/fittings', headers: { ...BROWSER, 'x-perfect-suit-profile': second.id } });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('PROFILE_CHANGED');
    const current = await t.app.inject({ method: 'GET', url: '/api/fittings', headers: { ...BROWSER, 'x-perfect-suit-profile': first.id } });
    expect(current.statusCode).toBe(200);
    // Status and the profile list still answer, so the window can catch up.
    const seen = await t.app.inject({ method: 'GET', url: '/api/system/status', headers: { ...BROWSER, 'x-perfect-suit-profile': second.id } });
    expect(seen.json().workspace.id).toBe(first.id);
  });

  it('renames, but never to a name another profile already has', async () => {
    const taken = await t.send('PATCH', `/api/workspaces/${second.id}`, { name: 'jordan' });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error.code).toBe('NAME_TAKEN');
    expect((await t.send('PATCH', `/api/workspaces/${second.id}`, { name: '   ' })).statusCode).toBe(400);
    expect((await t.send('PATCH', `/api/workspaces/${second.id}`, { name: 'x'.repeat(41) })).statusCode).toBe(400);
    expect((await t.send('PATCH', `/api/workspaces/${second.id}`, { name: 'Priya S.' })).json()).toMatchObject({ name: 'Priya S.' });
  });

  it('deletes only a profile that is not in use, and only with confirmation', async () => {
    const active = await t.send('DELETE', `/api/workspaces/${first.id}`, { confirm: 'DELETE PROFILE' });
    expect(active.statusCode).toBe(409);
    expect(active.json().error.code).toBe('PROFILE_ACTIVE');
    expect((await t.send('DELETE', `/api/workspaces/${second.id}`)).statusCode).toBe(400);
    expect((await t.send('DELETE', `/api/workspaces/${second.id}`, { confirm: 'DELETE PROFILE' })).statusCode).toBe(200);
    expect(existsSync(join(t.dataDir, 'workspaces', second.id))).toBe(false);
    expect((await list(t)).map((w) => w.id)).toEqual([first.id]);
    expect((await t.get('/api/fittings')).json()).toHaveLength(2);
  });

  it('deleting the first profile removes its files from the data folder and leaves the others alone', async () => {
    const other = (await t.send('POST', '/api/workspaces', { name: 'Sam', activate: true })).json() as WorkspaceView;
    expect((await t.send('DELETE', `/api/workspaces/${first.id}`, { confirm: 'DELETE PROFILE' })).statusCode).toBe(200);
    for (const gone of ['perfect-suit.db', 'perfect-suit.db-wal', 'uploads', 'documents']) expect(existsSync(join(t.dataDir, gone))).toBe(false);
    expect(existsSync(join(t.dataDir, 'workspaces', other.id, 'perfect-suit.db'))).toBe(true);
    expect((await status(t)).workspace).toMatchObject({ id: other.id, name: 'Sam', count: 1 });
  });
});

describe('profiles across restarts', () => {
  it('upgrades an install from before profiles: its data becomes the first profile, untouched', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'perfect-suit-upgrade-'));
    try {
      const old = createContext({ host: '127.0.0.1', port: 7848, dataDir, claudePath: null, webDistDir: null, logLevel: 'silent' }, { ai: () => new ScriptedAi(), log: quiet });
      old.settings.acknowledgePrivacy();
      old.settings.update({ gapThreshold: 22 });
      await old.close();
      expect(existsSync(join(dataDir, 'workspaces.json'))).toBe(false);

      const t = await makeTestApp({ dataDir });
      try {
        const s = await status(t);
        expect(s.workspace).toMatchObject({ count: 1, active: true });
        expect(s.privacy.acknowledged).toBe(true);
        expect((await t.get('/api/settings')).json()).toMatchObject({ gapThreshold: 22 });
      } finally {
        await t.close();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('reopens the profile that was active, and rebuilds a lost profile list from the folders', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'perfect-suit-restart-'));
    try {
      let priya: WorkspaceView;
      const a = await makeTestApp({ dataDir });
      try {
        priya = (await a.send('POST', '/api/workspaces', { name: 'Priya', activate: true })).json() as WorkspaceView;
        await a.send('POST', '/api/privacy/acknowledge');
      } finally {
        await a.close();
      }

      const b = await makeTestApp({ dataDir });
      try {
        expect((await status(b)).workspace).toMatchObject({ id: priya.id, name: 'Priya', count: 2 });
        expect((await status(b)).privacy.acknowledged).toBe(true);
      } finally {
        await b.close();
      }

      writeFileSync(join(dataDir, 'workspaces.json'), '{ not json');
      const c = await makeTestApp({ dataDir });
      try {
        const names = (await list(c)).map((w) => w.name);
        expect(names).toHaveLength(2);
        expect((await list(c)).some((w) => w.id === priya.id)).toBe(true);
        expect(existsSync(join(dataDir, 'workspaces.json.unreadable'))).toBe(true);
      } finally {
        await c.close();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
