import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActivityItem, ApplicationSummary, FittingSummary, FittingView, OperationView } from '../../src/web/lib/api.ts';
import { JOB_TEXT, resumePdf } from '../fixtures/build.ts';
import { makeTestApp, type TestApp } from '../helpers/app.ts';

/* Several analyses and tailoring runs at once: nothing waits for unrelated work, and the app can say what it is doing. */

const job = (n: number): string => `${JOB_TEXT}\n(Posting ${n} of several.)`;
const ROLE = { title: 'Senior Backend Engineer, Shipment Platform', detail: 'Northstar Logistics' };

async function measure(t: TestApp, text: string): Promise<{ fitting: FittingView; operation: OperationView }> {
  const res = await t.send('POST', '/api/fittings', { source: 'text', text });
  expect(res.statusCode).toBe(200);
  return res.json() as { fitting: FittingView; operation: OperationView };
}

const operation = async (t: TestApp, id: string): Promise<OperationView> => (await t.get(`/api/operations/${id}`)).json() as OperationView;
const fitting = async (t: TestApp, id: string): Promise<FittingView> => (await t.get(`/api/fittings/${id}`)).json() as FittingView;
const fittings = async (t: TestApp): Promise<FittingSummary[]> => (await t.get('/api/fittings')).json() as FittingSummary[];
const activity = async (t: TestApp): Promise<ActivityItem[]> => (await t.get('/api/activity')).json() as ActivityItem[];

async function ready(t: TestApp): Promise<void> {
  expect((await t.send('POST', '/api/privacy/acknowledge')).statusCode).toBe(200);
  expect((await t.upload('/api/profile/resume', 'Jordan Reyes.pdf', await resumePdf(), 'application/pdf')).statusCode).toBe(200);
  await t.idle();
}

/** Measure one job and answer its mandatory question, so it (and every later job like it) can be tailored. */
async function eligible(t: TestApp, text: string): Promise<string> {
  const { fitting: f } = await measure(t, text);
  await t.idle();
  const view = await fitting(t, f.id);
  const hard = view.gap!.clarifications.find((c) => c.reason === 'hard_prerequisite');
  if (hard) await t.send('POST', `/api/fittings/${f.id}/answers`, { answers: [{ requirementId: hard.requirementId, answer: 'yes', details: 'US citizen; no sponsorship needed.' }] });
  expect((await fitting(t, f.id)).gap!.canGenerate).toBe(true);
  return f.id;
}

describe('working on several things at once', () => {
  let t: TestApp;
  let first = '';
  let second = '';

  beforeAll(async () => {
    t = await makeTestApp();
    await ready(t);
  });
  afterAll(async () => {
    await t.close();
  });

  it('measures several jobs side by side', async () => {
    t.ai.delayMs = 120;
    t.ai.peak = 0;
    const started = [await measure(t, job(1)), await measure(t, job(2)), await measure(t, job(3))];
    expect(started.map((s) => s.operation.status)).toEqual(['running', 'running', 'running']);
    expect((await fittings(t)).map((f) => f.analyzing)).toEqual([true, true, true]);
    // Work in progress comes first; the resume read that finished earlier is still listed after it, by its file name.
    const during = await activity(t);
    expect(during.map((a) => [a.kind, a.status])).toEqual([['fitting.analyze', 'running'], ['fitting.analyze', 'running'], ['fitting.analyze', 'running'], ['profile.analyze', 'succeeded']]);
    expect(during[0]!.subject).toEqual({ title: null, detail: null });
    expect(during[3]!.subject).toEqual({ title: 'Jordan Reyes.pdf', detail: null });

    await t.idle();
    t.ai.delayMs = 0;
    expect(t.ai.peak).toBe(3);
    for (const s of started) expect((await operation(t, s.operation.id)).status).toBe('succeeded');
    expect((await fittings(t)).map((f) => [f.status, f.analyzing])).toEqual([['ready', false], ['ready', false], ['ready', false]]);
    // Finished work stays listed for a while, named after the job it was about.
    const after = await activity(t);
    expect(after.filter((a) => a.kind === 'fitting.analyze' && a.status === 'succeeded')).toHaveLength(3);
    expect(after.find((a) => a.id === started[0]!.operation.id)!.subject).toEqual(ROLE);
    first = started[0]!.fitting.id;
    second = started[1]!.fitting.id;
  });

  it('tailors two suits and measures a new job, all at the same time', async () => {
    const view = await fitting(t, first);
    const hard = view.gap!.clarifications.find((c) => c.reason === 'hard_prerequisite')!;
    await t.send('POST', `/api/fittings/${first}/answers`, { answers: [{ requirementId: hard.requirementId, answer: 'yes', details: 'US citizen; no sponsorship needed.' }] });

    t.ai.delayMs = 120;
    t.ai.peak = 0;
    const suits = [await t.send('POST', `/api/fittings/${first}/generate`), await t.send('POST', `/api/fittings/${second}/generate`)];
    expect(suits.map((r) => r.statusCode)).toEqual([200, 200]);
    const another = await measure(t, job(4));
    const ops = [...suits.map((r) => (r.json() as { operation: OperationView }).operation), another.operation];
    expect(ops.map((op) => op.status)).toEqual(['running', 'running', 'running']);

    const list = await fittings(t);
    expect(list.find((f) => f.id === first)).toMatchObject({ generating: true, analyzing: false });
    expect(list.find((f) => f.id === second)).toMatchObject({ generating: true, analyzing: false });
    expect(list.find((f) => f.id === another.fitting.id)).toMatchObject({ generating: false, analyzing: true });
    expect((await fitting(t, first)).generation!.id).toBe(ops[0]!.id);
    // The same suit is never started twice.
    expect((await t.send('POST', `/api/fittings/${first}/generate`)).json().error.code).toBe('ALREADY_RUNNING');

    await t.idle();
    t.ai.delayMs = 0;
    expect(t.ai.peak).toBe(3);
    for (const op of ops) expect((await operation(t, op.id)).status).toBe('succeeded');
    const made = (await t.get('/api/applications')).json() as ApplicationSummary[];
    expect(made).toHaveLength(2);
    const done = (await activity(t)).find((a) => a.id === ops[0]!.id)!;
    expect(done.subject).toEqual(ROLE);
    expect(made.map((a) => a.id)).toContain((done.result as { applicationId: string }).applicationId);
    expect((await fittings(t)).some((f) => f.generating || f.analyzing)).toBe(false);
  });

  it('says why tailoring stopped, even if nobody was watching, until a later run succeeds', async () => {
    t.ai.fail('suit.audit', 'AI_OVERLOADED');
    const failed = (await t.send('POST', `/api/fittings/${first}/generate`)).json().operation as OperationView;
    await t.idle();
    t.ai.clearFailure('suit.audit');
    expect((await operation(t, failed.id)).status).toBe('failed');
    const view = await fitting(t, first);
    expect(view.generation).toBeNull();
    expect(view.generationFailure).toMatchObject({ code: 'AI_OVERLOADED', retryable: true });
    expect((await activity(t)).find((a) => a.id === failed.id)).toMatchObject({ status: 'failed', subject: ROLE });
    // The other job's suit is unaffected.
    expect((await fitting(t, second)).generationFailure).toBeNull();

    await t.send('POST', `/api/fittings/${first}/generate`);
    await t.idle();
    expect((await fitting(t, first)).generationFailure).toBeNull();
  });

  it('leaves out work that was cancelled, and finished work whose result was deleted', async () => {
    t.ai.delayMs = 5000;
    const { fitting: f, operation: op } = await measure(t, job(5));
    expect((await t.send('POST', `/api/operations/${op.id}/cancel`)).statusCode).toBe(200);
    await t.idle();
    t.ai.delayMs = 0;
    expect((await operation(t, op.id)).status).toBe('cancelled');
    expect((await activity(t)).some((a) => a.id === op.id)).toBe(false);
    expect((await t.send('DELETE', `/api/fittings/${f.id}`)).statusCode).toBe(200);

    const suits = (await activity(t)).filter((a) => a.kind === 'suit.generate' && a.status === 'succeeded');
    const gone = suits[0]!;
    expect((await t.send('DELETE', `/api/applications/${(gone.result as { applicationId: string }).applicationId}`)).statusCode).toBe(200);
    expect((await activity(t)).some((a) => a.id === gone.id)).toBe(false);
  });

  it('stops tailoring a job that is discarded, and saves nothing for it', async () => {
    const id = await eligible(t, job(6));
    const before = ((await t.get('/api/applications')).json() as ApplicationSummary[]).length;
    t.ai.delayMs = 5000;
    const op = (await t.send('POST', `/api/fittings/${id}/generate`)).json().operation as OperationView;
    expect(op.status).toBe('running');
    expect((await t.send('DELETE', `/api/fittings/${id}`)).statusCode).toBe(200);
    await t.idle();
    t.ai.delayMs = 0;
    expect((await operation(t, op.id)).status).toBe('cancelled');
    expect((await t.get('/api/applications')).json()).toHaveLength(before);
  });
});

describe('the limit on work at once', () => {
  it('makes the rest wait their turn, and a waiting job can be cancelled at once', async () => {
    const t = await makeTestApp({ maxParallel: 2 });
    try {
      await ready(t);
      t.ai.delayMs = 150;
      t.ai.peak = 0;
      const started = [await measure(t, job(1)), await measure(t, job(2)), await measure(t, job(3)), await measure(t, job(4))];
      expect(started.map((s) => s.operation.status)).toEqual(['running', 'running', 'queued', 'queued']);
      // A waiting job is still shown as being measured.
      expect((await fittings(t)).every((f) => f.analyzing)).toBe(true);

      const cancelled = (await t.send('POST', `/api/operations/${started[3]!.operation.id}/cancel`)).json() as OperationView;
      expect(cancelled.status).toBe('cancelled');
      expect((await fitting(t, started[3]!.fitting.id)).status).toBe('failed');

      await t.idle();
      expect(t.ai.peak).toBe(2);
      expect((await operation(t, started[2]!.operation.id)).status).toBe('succeeded');
      expect(t.ai.calls.filter((c) => c.task === 'job.extract')).toHaveLength(3);
    } finally {
      await t.close();
    }
  });
});
