import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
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
 * Persistent, single-lane background operations. Work runs one at a time
 * (Claude calls are serialized anyway), progress is reported as named stages
 * rather than invented percentages, and state survives restarts: anything
 * left running when the process died is marked "interrupted" on startup.
 */
export class OperationRunner {
  private readonly db: Database;
  private readonly log: FastifyBaseLogger | Console;
  private readonly queue: Job[] = [];
  private readonly controllers = new Map<string, AbortController>();
  private running = false;
  private idleWaiters: Array<() => void> = [];

  constructor(db: Database, log: FastifyBaseLogger | Console = console) {
    this.db = db;
    this.log = log;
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
    this.queue.push({ id, controller, work, onSettled });
    void this.pump();
    return this.get(id)!;
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (let job = this.queue.shift(); job; job = this.queue.shift()) {
        await this.execute(job);
      }
    } finally {
      this.running = false;
      for (const w of this.idleWaiters.splice(0)) w();
    }
  }

  private async execute(job: Job): Promise<void> {
    const { id, controller } = job;
    if (controller.signal.aborted) {
      this.finish(id, 'cancelled', null, null);
      job.onSettled?.({ ok: false, error: new AppError('CANCELLED', 'Cancelled.') });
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
    return this.db.all<OpRow>(`SELECT * FROM operations WHERE status IN ${ACTIVE} ORDER BY created_at`).map(toView);
  }

  findActive(kind: OperationKind, subjectId: string): OperationView | null {
    const row = this.db.get<OpRow>(`SELECT * FROM operations WHERE kind = ? AND subject_id = ? AND status IN ${ACTIVE}`, kind, subjectId);
    return row ? toView(row) : null;
  }

  latestFor(subjectId: string): OperationView | null {
    const row = this.db.get<OpRow>('SELECT * FROM operations WHERE subject_id = ? ORDER BY created_at DESC LIMIT 1', subjectId);
    return row ? toView(row) : null;
  }

  cancel(id: string): OperationView {
    const op = this.get(id);
    if (!op) throw new AppError('NOT_FOUND', 'Operation not found.', { status: 404 });
    if (op.status !== 'queued' && op.status !== 'running') return op;
    this.controllers.get(id)?.abort();
    return this.get(id)!;
  }

  /** Resolve when no work is queued or running (used by tests and shutdown). */
  idle(): Promise<void> {
    if (!this.running && this.queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  shutdown(): void {
    for (const controller of this.controllers.values()) controller.abort();
  }

  /** Remove finished operation records older than the given age. */
  prune(maxAgeMs: number): void {
    const cutoff = new Date(Date.now() - maxAgeMs).toISOString();
    this.db.run(`DELETE FROM operations WHERE status NOT IN ${ACTIVE} AND updated_at < ?`, cutoff);
  }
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
