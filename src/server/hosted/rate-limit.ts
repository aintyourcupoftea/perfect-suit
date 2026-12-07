/**
 * Fixed-window request counters, in memory: one server process holds them
 * all. A key that has used up its window is refused until the window ends.
 */
export class RateLimiter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();
  private readonly timer: NodeJS.Timeout;

  constructor() {
    this.timer = setInterval(() => this.sweep(), 60_000);
    this.timer.unref();
  }

  /** Count one use of `key`; returns the seconds to wait when over `limit` per `windowMs`, else 0. */
  hit(key: string, limit: number, windowMs: number): number {
    const now = Date.now();
    let w = this.windows.get(key);
    if (!w || w.resetAt <= now) {
      w = { count: 0, resetAt: now + windowMs };
      this.windows.set(key, w);
    }
    w.count++;
    return w.count > limit ? Math.ceil((w.resetAt - now) / 1000) : 0;
  }

  /** Forget a key, e.g. failed sign-ins after one that succeeds. */
  reset(key: string): void {
    this.windows.delete(key);
  }

  private sweep(): void {
    const now = Date.now();
    for (const [key, w] of this.windows) if (w.resetAt <= now) this.windows.delete(key);
    // A flood of distinct keys can't grow the map without limit.
    if (this.windows.size > 200_000) this.windows.clear();
  }

  close(): void {
    clearInterval(this.timer);
  }
}
