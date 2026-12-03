import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { DEFAULT_MAX_PARALLEL } from '../config.ts';
import { AppError, toStoredError, type StoredError } from '../errors.ts';
import { fromJson, fromJsonOrNull, toJson, type Database } from '../storage/db.ts';

export type OperationKind = 'profile.analyze' | 'fitting.analyze' | 'fitting.rematch' | 'suit.generate' | 'suit.screen';
export type OperationStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
export type StageStatus = 'pending' | 'active' | 'done' | 'skipped' | 'failed';

export interface StageDef {
  key: string;
  label: string;
}

export interface StageView extends StageDef {
  status: StageStatus;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface OperationView {
  id: string;
  kind: OperationKind;
  subjectId: string | null;
  status: OperationStatus;
  stage: string | null;
  stages: StageView[];
  result: unknown;
  error: StoredError | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface OperationContext {
  id: string;
  signal: AbortSignal;
  /** Enter a named stage; the previous active stage is marked done. */
  stage(key: string): void;
  skip(key: string): void;
}

interface Job {
  id: string;
  /** What the work is about (one job posting, one suit, the resume). Two jobs about the same thing never overlap. */
  subject: string | null;
  controller: AbortController;
  work: (op: OperationContext) => Promise<unknown>;
  onSettled?: (outcome: { ok: boolean; error: unknown }) => void;
}

interface OpRow {
  id: string;
  kind: string;
  subject_id: string | null;
  status: string;
  stage: string | null;
  stages: string;
  result: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

const ACTIVE = "('queued', 'running')";

/**
 * Persistent background operations that run side by side. Up to `maxParallel`
 * run at once and the rest wait their turn, oldest first. Two operations about
 * the same subject (re-measuring a job while its suit is being tailored, say)
 * never overlap, so each one sees the other's finished result rather than a
 * half-written one. Progress is reported as named stages rather than invented
 * percentages, and state survives restarts: anything left running when the
 * process died is marked "interrupted" on startup.
 */
export class OperationRunner {
  private readonly db: Database;
  private readonly log: FastifyBaseLogger | Console;
  private readonly maxParallel: number;
  private readonly queue: Job[] = [];
  private readonly running = new Map<string, Job>();
  private readonly controllers = new Map<string, AbortController>();
  private idleWaiters: Array<() => void> = [];

  constructor(db: Database, log: FastifyBaseLogger | Console = console, maxParallel: number = DEFAULT_MAX_PARALLEL) {
    this.db = db;
    this.log = log;
    this.maxParallel = Math.max(1, Math.floor(maxParallel));
  }

  recoverInterrupted(): number {
    const now = new Date().toISOString();
    const err: StoredError = {
      code: 'INTERRUPTED',
      message: 'This operation was interrupted because Perfect Suit stopped before it finished.',
      action: 'Start it again.',
      retryable: true,
    };
    return this.db.run(
      `UPDATE operations SET status = 'interrupted', error = ?, updated_at = ?, finished_at = ? WHERE status IN ${ACTIVE}`,
      toJson(err),
      now,
      now,
    ).changes;
  }

  start(
    kind: OperationKind,
    subjectId: string | null,
    stages: StageDef[],
    work: (op: OperationContext) => Promise<unknown>,
    onSettled?: (outcome: { ok: boolean; error: unknown }) => void,
  ): OperationView {
    const existing = subjectId ? this.findActive(kind, subjectId) : null;
    if (existing) {
      throw new AppError('ALREADY_RUNNING', 'That is already in progress.', { status: 409, details: { operationId: existing.id } });
    }
    const id = randomUUID();
    const now = new Date().toISOString();
    const stageViews: StageView[] = stages.map((s) => ({ ...s, status: 'pending', startedAt: null, finishedAt: null }));
    this.db.run(
      `INSERT INTO operations (id, kind, subject_id, status, stage, stages, created_at, updated_at) VALUES (?, ?, ?, 'queued', NULL, ?, ?, ?)`,
      id,
      kind,
      subjectId,
      toJson(stageViews),
      now,
      now,
    );
    const controller = new AbortController();
    this.controllers.set(id, controller);
    this.queue.push({ id, subject: laneOf(kind, subjectId), controller, work, onSettled });
    this.pump();
    return this.get(id)!;
  }

  /** Start every waiting job that has a free slot and whose subject nothing else is working on. */
  private pump(): void {
    for (let i = 0; i < this.queue.length && this.running.size < this.maxParallel; ) {
      const job = this.queue[i]!;
      if (job.subject !== null && this.isBusy(job.subject)) {
        i++;
        continue;
      }
      this.queue.splice(i, 1);
      this.running.set(job.id, job);
      void this.execute(job)
        .catch((err: unknown) => this.log.error({ err, operation: job.id }, 'operation could not be recorded'))
        .finally(() => {
          this.running.delete(job.id);
          this.pump();
        });
      // Starting a job can change the queue (work may start more work), so look again from the front.
      i = 0;
    }
    if (this.running.size === 0 && this.queue.length === 0) {
      for (const w of this.idleWaiters.splice(0)) w();
    }
  }

  private isBusy(subject: string): boolean {
    for (const job of this.running.values()) if (job.subject === subject) return true;
    return false;
  }

  /** End a job that never started: there is nothing to stop, only the record to close. */
  private settleUnstarted(job: Job): void {
    this.controllers.delete(job.id);
    this.finish(job.id, 'cancelled', null, null);
    try {
      job.onSettled?.({ ok: false, error: new AppError('CANCELLED', 'Cancelled.') });
    } catch (hookErr) {
      this.log.error({ err: hookErr, operation: job.id }, 'operation cleanup failed');
    }
  }

  private async execute(job: Job): Promise<void> {
    const { id, controller } = job;
    if (controller.signal.aborted) {
      this.settleUnstarted(job);
      return;
    }
    this.update(id, { status: 'running' });
    const ctx: OperationContext = {
      id,
      signal: controller.signal,
      stage: (key) => this.enterStage(id, key),
      skip: (key) => this.setStage(id, key, 'skipped'),
    };
    try {
      const result = await job.work(ctx);
      if (controller.signal.aborted) throw new AppError('CANCELLED', 'Cancelled.');
      this.completeStages(id);
      this.finish(id, 'succeeded', result ?? null, null);
      job.onSettled?.({ ok: true, error: null });
    } catch (err) {
      const cancelled = controller.signal.aborted || (err instanceof AppError && (err.code === 'AI_CANCELLED' || err.code === 'CANCELLED'));
      if (!cancelled && !(err instanceof AppError)) this.log.error({ err, operation: id }, 'operation failed');
      this.failActiveStage(id);
      this.finish(id, cancelled ? 'cancelled' : 'failed', null, cancelled ? null : toStoredError(err));
      try {
        job.onSettled?.({ ok: false, error: err });
      } catch (hookErr) {
        this.log.error({ err: hookErr, operation: id }, 'operation cleanup failed');
      }
    } finally {
      this.controllers.delete(id);
    }
  }

  private row(id: string): OpRow | undefined {
    return this.db.get<OpRow>('SELECT * FROM operations WHERE id = ?', id);
  }

  private update(id: string, patch: { status?: OperationStatus; stage?: string | null; stages?: StageView[] }): void {
    const row = this.row(id);
    if (!row) return;
    this.db.run(
      'UPDATE operations SET status = ?, stage = ?, stages = ?, updated_at = ? WHERE id = ?',
      patch.status ?? row.status,
      patch.stage === undefined ? row.stage : patch.stage,
      patch.stages ? toJson(patch.stages) : row.stages,
      new Date().toISOString(),
      id,
    );
  }

  private stagesOf(id: string): StageView[] {
    const row = this.row(id);
    return row ? fromJson<StageView[]>(row.stages) : [];
  }

  private enterStage(id: string, key: string): void {
    const now = new Date().toISOString();
    const stages = this.stagesOf(id).map((s) => {
      if (s.status === 'active') return { ...s, status: 'done' as const, finishedAt: now };
      if (s.key === key) return { ...s, status: 'active' as const, startedAt: now };
      return s;
    });
    this.update(id, { stage: key, stages });
  }

  private setStage(id: string, key: string, status: StageStatus): void {
    const now = new Date().toISOString();
    this.update(id, { stages: this.stagesOf(id).map((s) => (s.key === key ? { ...s, status, finishedAt: now } : s)) });
  }

  private completeStages(id: string): void {
    const now = new Date().toISOString();
    this.update(id, {
      stage: null,
      stages: this.stagesOf(id).map((s) =>
        s.status === 'active' ? { ...s, status: 'done', finishedAt: now } : s.status === 'pending' ? { ...s, status: 'skipped' } : s,
      ),
    });
  }

  private failActiveStage(id: string): void {
    const now = new Date().toISOString();
    this.update(id, { stages: this.stagesOf(id).map((s) => (s.status === 'active' ? { ...s, status: 'failed', finishedAt: now } : s)) });
  }

  private finish(id: string, status: OperationStatus, result: unknown, error: StoredError | null): void {
    const now = new Date().toISOString();
    this.db.run(
      'UPDATE operations SET status = ?, result = ?, error = ?, updated_at = ?, finished_at = ? WHERE id = ?',
      status,
      result === null ? null : toJson(result),
      error ? toJson(error) : null,
      now,
      now,
      id,
    );
  }

  get(id: string): OperationView | null {
    const row = this.row(id);
    return row ? toView(row) : null;
  }

  listActive(): OperationView[] {
    return this.db.all<OpRow>(`SELECT * FROM operations WHERE status IN ${ACTIVE} ORDER BY created_at, rowid`).map(toView);
  }

  findActive(kind: OperationKind, subjectId: string): OperationView | null {
    const row = this.db.get<OpRow>(`SELECT * FROM operations WHERE kind = ? AND subject_id = ? AND status IN ${ACTIVE}`, kind, subjectId);
    return row ? toView(row) : null;
  }

  /** The most recent operation of one kind about one subject, whatever became of it. */
  latestOf(kind: OperationKind, subjectId: string): OperationView | null {
    const row = this.db.get<OpRow>('SELECT * FROM operations WHERE kind = ? AND subject_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1', kind, subjectId);
    return row ? toView(row) : null;
  }

  /** Everything in progress (oldest first), then what has finished since `since` (newest first). */
  listRecent(since: Date, limit = 30): OperationView[] {
    const finished = this.db.all<OpRow>(
      `SELECT * FROM operations WHERE status NOT IN ${ACTIVE} AND finished_at >= ? ORDER BY finished_at DESC, rowid DESC LIMIT ?`,
      since.toISOString(),
      limit,
    );
    return [...this.listActive(), ...finished.map(toView)];
  }

  cancel(id: string): OperationView {
    const op = this.get(id);
    if (!op) throw new AppError('NOT_FOUND', 'Operation not found.', { status: 404 });
    if (op.status !== 'queued' && op.status !== 'running') return op;
    const waiting = this.queue.findIndex((j) => j.id === id);
    if (waiting >= 0) {
      // Still waiting for its turn: it ends now, not whenever a slot would have come up.
      const [job] = this.queue.splice(waiting, 1);
      job!.controller.abort();
      this.settleUnstarted(job!);
      this.pump();
    } else {
      this.controllers.get(id)?.abort();
    }
    return this.get(id)!;
  }

  /** Resolve when no work is queued or running (used by tests and shutdown). */
  idle(): Promise<void> {
    if (this.running.size === 0 && this.queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  shutdown(): void {
    // Waiting work is closed while the database is still open; running work is told to stop.
    for (const job of this.queue.splice(0)) {
      job.controller.abort();
      this.settleUnstarted(job);
    }
    for (const controller of this.controllers.values()) controller.abort();
  }

  /** Remove finished operation records older than the given age. */
  prune(maxAgeMs: number): void {
    const cutoff = new Date(Date.now() - maxAgeMs).toISOString();
    this.db.run(`DELETE FROM operations WHERE status NOT IN ${ACTIVE} AND updated_at < ?`, cutoff);
  }
}

/**
 * Work in the same lane runs one after another. A lane is usually the subject itself. Resume reads
 * all share one, whichever version they are for: each ends by putting its version in use, so they
 * finish in the order they were started and the newest upload is the one that stays.
 */
function laneOf(kind: OperationKind, subjectId: string | null): string | null {
  return kind === 'profile.analyze' ? 'profile' : subjectId;
}

function toView(row: OpRow): OperationView {
  return {
    id: row.id,
    kind: row.kind as OperationKind,
    subjectId: row.subject_id,
    status: row.status as OperationStatus,
    stage: row.stage,
    stages: fromJson<StageView[]>(row.stages),
    result: fromJsonOrNull<unknown>(row.result),
    error: fromJsonOrNull<StoredError>(row.error),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
  };
}
