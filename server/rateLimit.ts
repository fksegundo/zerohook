interface CounterEntry {
  windowStart: number;
  count: number;
  prevCount: number;
}

/**
 * Memory-bounded sliding window counter rate limiter.
 * Stores O(1) memory per key (3 numbers instead of an array of timestamps)
 * and periodically evicts expired entries on a background timer.
 */
export class SlidingWindowRateLimiter {
  private buckets = new Map<string, CounterEntry>();
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    limitPerWindow: number,
    windowMs = 60_000,
    maxKeys = 20_000
  ) {
    this.limit = limitPerWindow;
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;

    if (this.limit > 0) {
      this.cleanupTimer = setInterval(() => this.evictExpired(), this.windowMs);
      this.cleanupTimer.unref();
    }
  }

  check(key: string, now = Date.now()): { allowed: boolean; retryAfterSec: number } {
    if (this.limit <= 0) return { allowed: true, retryAfterSec: 0 };

    const currentWindowStart = Math.floor(now / this.windowMs) * this.windowMs;
    let entry = this.buckets.get(key);

    if (!entry) {
      if (this.buckets.size >= this.maxKeys) {
        this.evictExpired(now);
        if (this.buckets.size >= this.maxKeys) {
          // Drop oldest inserted key to keep memory strictly bounded
          const oldestKey = this.buckets.keys().next().value;
          if (oldestKey !== undefined) this.buckets.delete(oldestKey);
        }
      }
      entry = { windowStart: currentWindowStart, count: 0, prevCount: 0 };
      this.buckets.set(key, entry);
    } else if (entry.windowStart < currentWindowStart) {
      const windowsElapsed = Math.floor(
        (currentWindowStart - entry.windowStart) / this.windowMs
      );
      entry.prevCount = windowsElapsed === 1 ? entry.count : 0;
      entry.count = 0;
      entry.windowStart = currentWindowStart;
    }

    const elapsedInWindow = now - currentWindowStart;
    const prevWeight = Math.max(0, 1 - elapsedInWindow / this.windowMs);
    const estimated = entry.count + entry.prevCount * prevWeight;

    if (estimated >= this.limit) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((this.windowMs - elapsedInWindow) / 1000)
      );
      return { allowed: false, retryAfterSec };
    }

    entry.count += 1;
    return { allowed: true, retryAfterSec: 0 };
  }

  evictExpired(now = Date.now()): void {
    const staleBefore = now - this.windowMs * 2;
    for (const [key, entry] of this.buckets) {
      if (entry.windowStart < staleBefore) {
        this.buckets.delete(key);
      }
    }
  }

  size(): number {
    return this.buckets.size;
  }

  close(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    this.buckets.clear();
  }
}
