import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SavedFolder } from '../../src/server/applications/suit-folders.ts';
import type { ApplicationView, FittingView, OperationView } from '../../src/web/lib/api.ts';
import { JOB_TEXT, resumePdf } from '../fixtures/build.ts';
import { makeTestApp, type TestApp } from '../helpers/app.ts';

async function settle(t: TestApp, op: OperationView): Promise<OperationView> {
  await t.idle();
  return (await t.get(`/api/operations/${op.id}`)).json() as OperationView;
}

/** Measure a job, answer its must-have question, and tailor it: the id of the new suit. */
async function tailor(t: TestApp, text: string): Promise<{ fittingId: string; appId: string }> {
  const res = await t.send('POST', '/api/fittings', { source: 'text', text });
  const { fitting, operation } = res.json() as { fitting: FittingView; operation: OperationView };
  await settle(t, operation);
  const f = (await t.get(`/api/fittings/${fitting.id}`)).json() as FittingView;
  const hard = f.gap!.clarifications.find((c) => c.reason === 'hard_prerequisite');
  if (hard) await t.send('POST', `/api/fittings/${f.id}/answers`, { answers: [{ requirementId: hard.requirementId, answer: 'yes', details: 'US citizen.' }] });
  return { fittingId: f.id, appId: await tailorAgain(t, f.id) };
}

async function tailorAgain(t: TestApp, fittingId: string): Promise<string> {
  const op = await settle(t, (await t.send('POST', `/api/fittings/${fittingId}/generate`)).json().operation);
  expect(op.status).toBe('succeeded');
  return (op.result as { applicationId: string }).applicationId;
}

const ls = (dir: string): string[] => readdirSync(dir).filter((f) => !f.startsWith('.')).sort();

describe('saving suits to a folder of their own', () => {
  let t: TestApp;
  let first = '';
  let fittingId = '';
  let saved: SavedFolder;

  beforeAll(async () => {
    t = await makeTestApp();
    await t.send('POST', '/api/privacy/acknowledge');
    const up = await t.upload('/api/profile/resume', 'resume.pdf', await resumePdf(), 'application/pdf');
    await settle(t, up.json().operation);
    ({ fittingId, appId: first } = await tailor(t, JOB_TEXT));
  });
  afterAll(async () => {
    await t.close();
  });

  it('writes the resume, cover letter and posting into <Company>/<Role>, with recruiter-ready names', async () => {
    const before = (await t.get(`/api/applications/${first}`)).json() as ApplicationView;
    expect(before.saved).toBeNull();

    const res = await t.send('POST', `/api/applications/${first}/folder`, {});
    expect(res.statusCode).toBe(200);
    saved = res.json() as SavedFolder;
    expect(saved.folder).toMatch(/^Northstar Logistics\/Senior Backend Engineer.* \(\d{4}-\d{2}-\d{2}\)$/);
    const dir = join(t.suitsDir, ...saved.folder.split('/'));
    expect(ls(dir)).toEqual(['Job posting.txt', 'Jordan-A-Reyes-Cover-Letter-Northstar-Logistics.pdf', 'Jordan-A-Reyes-Resume-Northstar-Logistics.pdf']);
    expect(readFileSync(join(dir, 'Jordan-A-Reyes-Resume-Northstar-Logistics.pdf')).subarray(0, 5).toString()).toBe('%PDF-');
    // The saved PDF is byte for byte the file Download gives.
    const download = await t.get(`/api/applications/${first}/documents/resume/file?format=pdf`);
    expect(readFileSync(join(dir, 'Jordan-A-Reyes-Resume-Northstar-Logistics.pdf')).equals(download.rawPayload)).toBe(true);
    expect(readFileSync(join(dir, 'Job posting.txt'), 'utf8')).toContain('Northstar');

    const view = (await t.get(`/api/applications/${first}`)).json() as ApplicationView;
    expect(view.saved).toMatchObject({ folder: saved.folder, exists: true, editedSince: false });
    expect(((await t.get('/api/applications')).json() as Array<{ id: string; inFolder: boolean }>).find((a) => a.id === first)!.inFolder).toBe(true);
  });

  it('saving again replaces the files in place: no "(1)" copies, and files the person added are left alone', async () => {
    const dir = join(t.suitsDir, ...saved.folder.split('/'));
    writeFileSync(join(dir, 'my notes.txt'), 'call on Monday');
    const again = (await t.send('POST', `/api/applications/${first}/folder`, {})).json() as SavedFolder;
    expect(again.folder).toBe(saved.folder);
    expect(ls(dir)).toHaveLength(4);
    expect(ls(dir)).toContain('my notes.txt');
    expect(ls(join(t.suitsDir, 'Northstar Logistics'))).toHaveLength(1);
  });

  it('says when the suit was edited after it was saved', async () => {
    const app = (await t.get(`/api/applications/${first}`)).json() as ApplicationView;
    const edited = { ...app.documents.resume!.current.content, header: { ...app.documents.resume!.current.content.header, headline: 'Backend engineer, edited' } };
    expect((await t.send('PUT', `/api/applications/${first}/documents/resume`, { content: edited })).statusCode).toBe(200);
    expect(((await t.get(`/api/applications/${first}`)).json() as ApplicationView).saved!.editedSince).toBe(true);
    await t.send('POST', `/api/applications/${first}/folder`, {});
    expect(((await t.get(`/api/applications/${first}`)).json() as ApplicationView).saved!.editedSince).toBe(false);
  });

  it('puts the same job tailored again in the same folder, and asks before an older suit replaces a newer one', async () => {
    const second = await tailorAgain(t, fittingId);
    const res = (await t.send('POST', `/api/applications/${second}/folder`, {})).json() as SavedFolder;
    expect(res.folder).toBe(saved.folder);

    // The first suit's page now says its files there were replaced.
    const savedOf = async (id: string): Promise<SavedFolder> => ((await t.get(`/api/applications/${id}`)).json() as ApplicationView).saved!;
    expect((await savedOf(first)).replaced).toBe(true);
    expect((await savedOf(second)).replaced).toBe(false);

    const older = await t.send('POST', `/api/applications/${first}/folder`, {});
    expect(older.statusCode).toBe(409);
    expect(older.json().error).toMatchObject({ code: 'NEWER_SUIT_IN_FOLDER', details: { newerId: second } });
    expect((await t.send('POST', `/api/applications/${first}/folder`, { replaceNewer: true })).statusCode).toBe(200);
    expect((await savedOf(first)).replaced).toBe(false);
    expect((await savedOf(second)).replaced).toBe(true);
  });

  it('gives another posting with the same title its own folder, named by its job ID, under the same company', async () => {
    const { appId } = await tailor(t, `${JOB_TEXT}\n\nJob ID: 4458213`);
    const res = (await t.send('POST', `/api/applications/${appId}/folder`, {})).json() as SavedFolder;
    expect(res.folder).toMatch(/^Northstar Logistics\/Senior Backend Engineer.* \(Job 4458213\)$/);
    expect(ls(join(t.suitsDir, 'Northstar Logistics'))).toHaveLength(2);
  });

  it('shows the folder in the file manager, and refuses a suit that was never saved', async () => {
    expect((await t.send('POST', `/api/applications/${first}/folder/reveal`)).statusCode).toBe(200);
    const call = t.launched.at(-1)!;
    expect(call.args.join(' ')).toContain('Northstar Logistics');
    const unsaved = await tailorAgain(t, fittingId);
    const res = await t.send('POST', `/api/applications/${unsaved}/folder/reveal`);
    expect(res.json().error.code).toBe('NOT_SAVED');
  });

  it('only takes a full path for the suit folder, and the default comes back on request', async () => {
    expect((await t.send('PUT', '/api/suit-folder', { path: 'Documents/Suits' })).json().error.code).toBe('INVALID_FOLDER');
    const elsewhere = join(t.suitsDir, '..', 'Elsewhere');
    expect((await t.send('PUT', '/api/suit-folder', { path: elsewhere })).json()).toMatchObject({ isDefault: false });
    expect((await t.send('PUT', '/api/suit-folder', { path: null })).json()).toMatchObject({ isDefault: true });
  });

  it('finds Perfect Suit files in Downloads and moves only those into "Older downloads", never deleting one', async () => {
    mkdirSync(t.downloadsDir, { recursive: true });
    const ours = ['Jordan-A-Reyes-Resume-Acme.pdf', 'Jordan-A-Reyes-Cover-Letter-Acme (1).pdf', 'Jordan-A-Reyes-Resume HCL.docx'];
    for (const f of [...ours, 'holiday.pdf', 'Jordan-A-Reyes-Photo.pdf']) writeFileSync(join(t.downloadsDir, f), f);
    mkdirSync(join(t.suitsDir, 'Older downloads'), { recursive: true });
    writeFileSync(join(t.suitsDir, 'Older downloads', 'Jordan-A-Reyes-Resume-Acme.pdf'), 'moved earlier');

    const scan = (await t.get('/api/downloads/tidy')).json() as { files: Array<{ name: string }> };
    expect(scan.files.map((f) => f.name).sort()).toEqual([...ours].sort());

    const res = await t.send('POST', '/api/downloads/tidy', { names: [...ours, 'holiday.pdf', '../perfect-suit.db'] });
    expect(res.json().moved).toBe(3);
    expect(ls(t.downloadsDir)).toEqual(['Jordan-A-Reyes-Photo.pdf', 'holiday.pdf']);
    expect(ls(join(t.suitsDir, 'Older downloads'))).toEqual([
      'Jordan-A-Reyes-Cover-Letter-Acme (1).pdf',
      'Jordan-A-Reyes-Resume HCL.docx',
      'Jordan-A-Reyes-Resume-Acme (2).pdf',
      'Jordan-A-Reyes-Resume-Acme.pdf',
    ]);
  });

  it('explains a folder it isn’t allowed to read, instead of failing with an internal error', async () => {
    chmodSync(t.downloadsDir, 0o000);
    try {
      const res = await t.get('/api/downloads/tidy');
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('FOLDER_NOT_READABLE');
    } finally {
      chmodSync(t.downloadsDir, 0o755);
    }
  });

  it('leaves saved folders alone when a suit or all the data is deleted: they are the person’s files', async () => {
    const dir = join(t.suitsDir, ...saved.folder.split('/'));
    expect((await t.send('DELETE', `/api/applications/${first}`)).statusCode).toBe(200);
    expect(existsSync(join(dir, 'Jordan-A-Reyes-Resume-Northstar-Logistics.pdf'))).toBe(true);
    expect((await t.send('DELETE', '/api/data', { confirm: 'DELETE ALL MY DATA' })).statusCode).toBe(200);
    expect(existsSync(dir)).toBe(true);
    expect(t.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM suit_folders')!.n).toBe(0);
  });
});
