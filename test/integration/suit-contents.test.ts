import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SavedFolder } from '../../src/server/applications/suit-folders.ts';
import type { ApplicationView, FittingView, OperationView } from '../../src/web/lib/api.ts';
import { JOB_TEXT, resumePdf } from '../fixtures/build.ts';
import { makeTestApp, type TestApp } from '../helpers/app.ts';

const files = (t: TestApp): string[] => readdirSync(join(t.dataDir, 'documents')).filter((f) => !f.startsWith('.'));

async function settle(t: TestApp, op: OperationView | null | undefined): Promise<OperationView> {
  if (!op) throw new Error('expected an operation');
  await t.idle();
  return (await t.get(`/api/operations/${op.id}`)).json() as OperationView;
}

describe('tailoring only a resume or only a cover letter', () => {
  let t: TestApp;
  let fittingId = '';

  async function make(contents: 'resume' | 'cover_letter'): Promise<{ op: OperationView; app: ApplicationView; tasks: string[] }> {
    const before = t.ai.calls.length;
    const res = await t.send('POST', `/api/fittings/${fittingId}/generate`, { contents });
    expect(res.statusCode).toBe(200);
    const op = await settle(t, res.json().operation);
    expect(op.status).toBe('succeeded');
    const app = (await t.get(`/api/applications/${(op.result as { applicationId: string }).applicationId}`)).json() as ApplicationView;
    return { op, app, tasks: t.ai.calls.slice(before).map((c) => c.task) };
  }

  beforeAll(async () => {
    t = await makeTestApp();
    await t.send('POST', '/api/privacy/acknowledge');
    const up = await t.upload('/api/profile/resume', 'resume.pdf', await resumePdf(), 'application/pdf');
    await settle(t, up.json().operation);
    const { fitting, operation } = (await t.send('POST', '/api/fittings', { source: 'text', text: JOB_TEXT })).json() as { fitting: FittingView; operation: OperationView };
    await settle(t, operation);
    const f = (await t.get(`/api/fittings/${fitting.id}`)).json() as FittingView;
    const hard = f.gap!.clarifications.find((c) => c.reason === 'hard_prerequisite')!;
    await t.send('POST', `/api/fittings/${f.id}/answers`, { answers: [{ requirementId: hard.requirementId, answer: 'yes', details: 'US citizen.' }] });
    fittingId = f.id;
  });
  afterAll(async () => {
    await t.close();
  });

  it('refuses a kind of suit it does not make', async () => {
    const res = await t.send('POST', `/api/fittings/${fittingId}/generate`, { contents: 'portfolio' });
    expect(res.statusCode).toBe(400);
  });

  it('makes a resume on its own, screened and fact-checked, with no letter', async () => {
    const { op, app, tasks } = await make('resume');
    expect(op.stages.map((s) => s.key)).toEqual(['generate', 'strengthen', 'audit', 'finish', 'panel']);
    expect(op.stages[0]!.label).not.toMatch(/cover letter/);
    expect(Object.keys(app.documents)).toEqual(['resume']);
    expect(app.generation.documents).toBe('resume');
    expect(app.validation.passed).toBe(true);
    expect(app.validation.screening).not.toBeNull();
    expect(app.validation.checks.map((c) => c.id)).not.toContain('consistency');
    expect(app.validation.checks.find((c) => c.id === 'layout')!.detail).not.toMatch(/Cover letter/);
    expect(tasks).toContain('suit.strengthen');
    expect(files(t)).toHaveLength(2);

    expect((await t.get(`/api/applications/${app.id}/documents/resume/file?format=pdf`)).statusCode).toBe(200);
    expect((await t.get(`/api/applications/${app.id}/documents/cover_letter/file?format=pdf`)).statusCode).toBe(404);
    const text = (await t.get(`/api/applications/${app.id}/documents/resume/file?format=txt`)).body;
    expect(text).toMatch(/^Jordan A\. Reyes/);
  });

  it('makes a cover letter on its own, without the screener’s reads of a resume', async () => {
    const before = files(t).length;
    const { op, app, tasks } = await make('cover_letter');
    expect(op.stages.map((s) => s.key)).toEqual(['generate', 'audit', 'finish']);
    expect(op.stages.every((s) => s.status === 'done')).toBe(true);
    expect(Object.keys(app.documents)).toEqual(['cover_letter']);
    expect(app.generation.documents).toBe('cover_letter');
    expect(app.validation.passed).toBe(true);
    expect(app.validation.screening).toBeNull();
    expect(app.validation.checks.map((c) => c.id)).not.toContain('consistency');
    expect(app.validation.checks.map((c) => c.id)).not.toContain('coverage');
    expect(tasks).toEqual(['suit.generate', 'suit.audit']);
    expect(files(t)).toHaveLength(before + 2);

    expect((await t.get(`/api/applications/${app.id}/documents/cover_letter/file?format=docx`)).statusCode).toBe(200);
    expect((await t.get(`/api/applications/${app.id}/documents/resume/file?format=pdf`)).statusCode).toBe(404);
    expect((await t.send('PUT', `/api/applications/${app.id}/documents/resume`, { content: {} })).statusCode).toBe(404);

    // The history list says what each suit holds, so its download button fetches a file that exists.
    const listed = (await t.get('/api/applications')).json() as Array<{ id: string; kinds: string[] }>;
    expect(listed.find((a) => a.id === app.id)!.kinds).toEqual(['cover_letter']);

    // The panel reads a resume, so a letter on its own is not sent to it.
    const screen = await t.send('POST', `/api/applications/${app.id}/screen`);
    expect(screen.statusCode).toBe(409);
    expect(screen.json().error.code).toBe('NO_RESUME');

    // Saved to its folder with just the letter and the posting.
    const saved = (await t.send('POST', `/api/applications/${app.id}/folder`, {})).json() as SavedFolder;
    const inFolder = readdirSync(join(t.suitsDir, ...saved.folder.split('/')));
    expect(inFolder.some((n) => /Cover-Letter/i.test(n))).toBe(true);
    expect(inFolder.some((n) => /-Resume-/.test(n))).toBe(false);
  });

  it('still makes both when nothing is chosen', async () => {
    const op = await settle(t, (await t.send('POST', `/api/fittings/${fittingId}/generate`)).json().operation);
    const app = (await t.get(`/api/applications/${(op.result as { applicationId: string }).applicationId}`)).json() as ApplicationView;
    expect(Object.keys(app.documents).sort()).toEqual(['cover_letter', 'resume']);
    expect(app.generation.documents).toBe('both');
  });
});
