import { AiError } from '../ai/errors.ts';
import { Semaphore } from '../ai/semaphore.ts';
import type { AiProvider, ProviderStatus, StructuredRequest, StructuredResponse } from '../ai/types.ts';
import { recordAiCall } from '../context.ts';
import type { Database } from '../storage/db.ts';
import type { AccountStore } from './accounts.ts';

/** Problems with the operator's own API account: the person can't fix them, so they are told only that the service is unavailable. */
const OPERATOR_PROBLEMS = new Set(['AI_NOT_AUTHENTICATED', 'AI_PAID_AUTH_BLOCKED', 'AI_MODEL_UNAVAILABLE', 'AI_NOT_INSTALLED', 'AI_USAGE_LIMIT']);

const unavailable = (): AiError =>
  new AiError('AI_FAILED', { message: 'The AI service is unavailable right now.', action: 'Try again later. Nothing you entered was lost.' });

/**
 * One person's view of the server's AI connection: it refuses requests
 * without a pass, counts their requests against a daily allowance, keeps
 * them to a few at once so one person can't take every slot, records
 * diagnostics in their own database, and hides problems with the
 * operator's API account behind a plain "unavailable".
 */
export class TenantAi implements AiProvider {
  readonly id = 'hosted';
  private readonly inner: AiProvider;
  private readonly accounts: AccountStore;
  private readonly userId: string;
  private readonly dailyLimit: number;
  private readonly slots: Semaphore;
  private readonly gate: () => void;
  private readonly log: Pick<Console, 'warn'>;
  private db: Database | null = null;

  constructor(opts: {
    inner: AiProvider;
    accounts: AccountStore;
    userId: string;
    dailyLimit: number;
    parallel: number;
    /** Throws when the person may not use the AI service now (no pass). */
    gate?: () => void;
    log: Pick<Console, 'warn'>;
  }) {
    this.inner = opts.inner;
    this.accounts = opts.accounts;
    this.userId = opts.userId;
    this.dailyLimit = opts.dailyLimit;
    this.slots = new Semaphore(opts.parallel);
    this.gate = opts.gate ?? (() => {});
    this.log = opts.log;
  }

  get label(): string {
    return this.inner.label;
  }

  serviceKey(): string {
    return this.inner.serviceKey?.() ?? 'anthropic';
  }

  /** The person's database, for diagnostics; set once their context is open. */
  attach(db: Database): void {
    this.db = db;
  }

  async status(): Promise<ProviderStatus> {
    const s = await this.inner.status();
    return {
      provider: this.id,
      label: this.label,
      installed: true,
      version: null,
      binary: null,
      loggedIn: true,
      authMethod: null,
      subscriptionType: null,
      paidUsage: false,
      ready: s.ready,
      problems: s.ready ? [] : [{ code: 'AI_UNAVAILABLE', message: 'The AI service is unavailable right now.', action: 'Try again later.' }],
      checkedAt: s.checkedAt,
      service: s.service ?? 'Claude',
      models: s.models ?? null,
    };
  }

  async generate<T>(req: StructuredRequest<T>): Promise<StructuredResponse<T>> {
    const started = Date.now();
    const record = (ok: boolean, errorCode: string | null, res?: StructuredResponse<T>): void => {
      if (!this.db) return;
      try {
        recordAiCall(this.db, {
          task: req.task,
          operationId: req.operationId ?? null,
          provider: this.id,
          model: res?.meta.model ?? null,
          ok,
          errorCode,
          durationMs: Date.now() - started,
          inputChars: req.prompt.length,
          outputTokens: res?.meta.outputTokens ?? null,
          costEstimateUsd: res?.meta.costEstimateUsd ?? null,
        });
      } catch {
        /* the database may have closed with the person's context */
      }
    };
    try {
      this.gate();
    } catch (err) {
      record(false, (err as { code?: string }).code ?? 'REFUSED');
      throw err;
    }
    // Counted before the request is made, so a failing request still uses the allowance and can't be repeated for free.
    if (!this.accounts.takeAiCall(this.userId, this.dailyLimit)) {
      record(false, 'AI_DAILY_LIMIT');
      throw new AiError('AI_USAGE_LIMIT', {
        message: `You have used today’s allowance of ${this.dailyLimit} AI requests.`,
        action: 'It resets at midnight UTC. Everything you have made so far is saved.',
      });
    }
    const release = await this.slots.acquire(req.signal);
    try {
      const res = await this.inner.generate(req);
      record(true, null, res);
      return res;
    } catch (err) {
      let out = err instanceof AiError ? err : new AiError('AI_FAILED', { cause: err });
      if (OPERATOR_PROBLEMS.has(out.code)) {
        this.log.warn(`AI service problem for the operator to fix: ${out.code} (${out.message})`);
        out = unavailable();
      } else if (out.code === 'AI_FAILED') {
        // Its default advice is about Claude Code on the person's own computer; here only "try again" is theirs to do.
        out = new AiError('AI_FAILED', { action: 'Try again in a few minutes. Nothing you entered was lost.' });
      }
      record(false, out.code);
      throw out;
    } finally {
      release();
    }
  }

  async shutdown(): Promise<void> {
    /* the shared connection belongs to the server, not to one person */
  }
}
