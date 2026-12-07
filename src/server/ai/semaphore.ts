import { AiError } from './errors.ts';

/** A counting lock: at most `count` holders at once, the rest wait in order (and can give up through an AbortSignal). */
export class Semaphore {
  private available: number;
  private waiters: Array<() => void> = [];
  constructor(count: number) {
    this.available = count;
  }
  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (this.available > 0) {
      this.available--;
      return () => this.release();
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        this.waiters = this.waiters.filter((w) => w !== grant);
        reject(new AiError('AI_CANCELLED'));
      };
      const grant = (): void => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiters.push(grant);
    });
    return () => this.release();
  }
  private release(): void {
    const next = this.waiters.shift();
    if (next) next();
    else this.available++;
  }
}
