import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OperationRunner, type OperationContext } from '../../src/server/services/operations.ts';
import { Database } from '../../src/server/storage/db.ts';

const STAGES = [{ key: 'work', label: 'Working' }];
const quiet = { ...console, error: () => {} } as Console;

/** Work that runs until the test lets it finish (or it is cancelled). */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  const started: string[] = [];
  const work = (name: string) => async (op: OperationContext) => {
    started.push(name);
    op.stage('work');
    await Promise.race([opened, new Promise((_, reject) => op.signal.addEventListener('abort', () => reject(new Error('stopped'))))]);
    return { name };
  };
  return { open, started, work };
}

describe('background operations', () => {
  let db: Database;
  beforeEach(() => {
    db = new Database(':memory:');
  });
  afterEach(() => {
    db.close();
  });

  it('runs work about different things side by side', async () => {
    const ops = new OperationRunner(db, quiet, 4);
    const g = gate();
    const a = ops.start('fitting.analyze', 'job-a', STAGES, g.work('a'));
    const b = ops.start('suit.generate', 'job-b', STAGES, g.work('b'));
    const c = ops.start('suit.screen', 'suit-c', STAGES, g.work('c'));
    expect(g.started).toEqual(['a', 'b', 'c']);
    expect([a, b, c].map((op) => ops.get(op.id)!.status)).toEqual(['running', 'running', 'running']);
    g.open();
    await ops.idle();
    expect([a, b, c].map((op) => ops.get(op.id)!.status)).toEqual(['succeeded', 'succeeded', 'succeeded']);
    expect(ops.get(b.id)!.result).toEqual({ name: 'b' });
  });

  it('keeps to its limit and starts waiting work, oldest first, as slots free up', async () => {
    const ops = new OperationRunner(db, quiet, 2);
    const first = gate();
    const rest = gate();
    const a = ops.start('fitting.analyze', 'a', STAGES, first.work('a'));
    ops.start('fitting.analyze', 'b', STAGES, rest.work('b'));
    const c = ops.start('fitting.analyze', 'c', STAGES, rest.work('c'));
    const d = ops.start('fitting.analyze', 'd', STAGES, rest.work('d'));
    expect(first.started.concat(rest.started)).toEqual(['a', 'b']);
    expect(ops.get(c.id)!.status).toBe('queued');
    expect(ops.listActive()).toHaveLength(4);

    first.open();
    await expect.poll(() => ops.get(a.id)!.status).toBe('succeeded');
    // One slot came free: the oldest waiting job took it, the next still waits.
    expect(rest.started).toEqual(['b', 'c']);
    expect(ops.get(d.id)!.status).toBe('queued');
    rest.open();
    await ops.idle();
    expect(ops.listActive()).toHaveLength(0);
  });

  it('never overlaps two jobs about the same thing, without holding up the others', async () => {
    const ops = new OperationRunner(db, quiet, 4);
    const first = gate();
    const rest = gate();
    const tailoring = ops.start('suit.generate', 'job-a', STAGES, first.work('tailor a'));
    const remeasure = ops.start('fitting.rematch', 'job-a', STAGES, rest.work('re-measure a'));
    const other = ops.start('fitting.analyze', 'job-b', STAGES, rest.work('measure b'));
    expect(ops.get(remeasure.id)!.status).toBe('queued');
    expect(ops.get(other.id)!.status).toBe('running');
    expect(rest.started).toEqual(['measure b']);

    first.open();
    await expect.poll(() => ops.get(tailoring.id)!.status).toBe('succeeded');
    expect(rest.started).toEqual(['measure b', 're-measure a']);
    rest.open();
    await ops.idle();
  });

  it('reads resumes one after another, so the newest upload is the one left in use', async () => {
    const ops = new OperationRunner(db, quiet, 4);
    const first = gate();
    const second = gate();
    const older = ops.start('profile.analyze', 'version-1', STAGES, first.work('v1'));
    const newer = ops.start('profile.analyze', 'version-2', STAGES, second.work('v2'));
    const job = ops.start('fitting.analyze', 'job-a', STAGES, second.work('job'));
    expect(ops.get(newer.id)!.status).toBe('queued');
    expect(ops.get(job.id)!.status).toBe('running');
    second.open();
    await expect.poll(() => ops.get(job.id)!.status).toBe('succeeded');
    expect(ops.get(newer.id)!.status).toBe('queued');
    first.open();
    await ops.idle();
    expect(ops.get(older.id)!.finishedAt! <= ops.get(newer.id)!.finishedAt!).toBe(true);
    expect(second.started).toEqual(['job', 'v2']);
  });

  it('refuses a second copy of the same work', () => {
    const ops = new OperationRunner(db, quiet, 4);
    const g = gate();
    const first = ops.start('suit.generate', 'job-a', STAGES, g.work('a'));
    expect(() => ops.start('suit.generate', 'job-a', STAGES, g.work('again'))).toThrowError(/already in progress/);
    ops.cancel(first.id);
  });

  it('cancels waiting work at once, and running work when it stops', async () => {
    const ops = new OperationRunner(db, quiet, 1);
    const g = gate();
    const settled: string[] = [];
    const running = ops.start('fitting.analyze', 'a', STAGES, g.work('a'), () => settled.push('a'));
    const waiting = ops.start('fitting.analyze', 'b', STAGES, g.work('b'), () => settled.push('b'));
    const last = ops.start('fitting.analyze', 'c', STAGES, g.work('c'));

    expect(ops.cancel(waiting.id).status).toBe('cancelled');
    expect(settled).toEqual(['b']);
    expect(g.started).toEqual(['a']);

    ops.cancel(running.id);
    await expect.poll(() => ops.get(running.id)!.status).toBe('cancelled');
    expect(ops.get(running.id)!.error).toBeNull();
    // The cancelled job's slot goes to the next one in line; the one cancelled while waiting never ran.
    await expect.poll(() => g.started).toEqual(['a', 'c']);
    g.open();
    await ops.idle();
    expect(ops.get(last.id)!.status).toBe('succeeded');
  });

  it('records a failure without disturbing its neighbours', async () => {
    const ops = new OperationRunner(db, quiet, 4);
    const g = gate();
    const good = ops.start('fitting.analyze', 'a', STAGES, g.work('a'));
    const bad = ops.start('fitting.analyze', 'b', STAGES, async (op) => {
      op.stage('work');
      await Promise.resolve();
      throw new Error('boom');
    });
    await expect.poll(() => ops.get(bad.id)!.status).toBe('failed');
    expect(ops.get(bad.id)!.stages[0]!.status).toBe('failed');
    expect(ops.get(good.id)!.status).toBe('running');
    g.open();
    await ops.idle();
    expect(ops.get(good.id)!.status).toBe('succeeded');
  });

  it('closes waiting work and stops running work on shutdown', async () => {
    const ops = new OperationRunner(db, quiet, 1);
    const g = gate();
    const running = ops.start('fitting.analyze', 'a', STAGES, g.work('a'));
    const waiting = ops.start('fitting.analyze', 'b', STAGES, g.work('b'));
    ops.shutdown();
    expect(ops.get(waiting.id)!.status).toBe('cancelled');
    await ops.idle();
    expect(ops.get(running.id)!.status).toBe('cancelled');
    expect(g.started).toEqual(['a']);
  });

  it('lists work in progress first, then what finished lately', async () => {
    const ops = new OperationRunner(db, quiet, 4);
    const done = gate();
    const open = gate();
    const finished = ops.start('fitting.analyze', 'a', STAGES, done.work('a'));
    done.open();
    await expect.poll(() => ops.get(finished.id)!.status).toBe('succeeded');
    const active = ops.start('suit.generate', 'b', STAGES, open.work('b'));
    expect(ops.listRecent(new Date(Date.now() - 60_000)).map((op) => op.id)).toEqual([active.id, finished.id]);
    expect(ops.listRecent(new Date(Date.now() + 60_000)).map((op) => op.id)).toEqual([active.id]);
    expect(ops.latestOf('fitting.analyze', 'a')!.id).toBe(finished.id);
    expect(ops.latestOf('suit.generate', 'a')).toBeNull();
    open.open();
    await ops.idle();
  });
});
