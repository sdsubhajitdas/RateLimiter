import type { Clock, RateLimiter, RateLimitResult } from "./types";
import { SystemClock } from "./clock";

export interface SlidingWindowLogConfig {
  limit: number;
  windowMs: number;
}

/**
 * Sliding window log: keeps the exact timestamp of every admitted request in
 * the trailing `windowMs`, evicting anything older on each call. Unlike the
 * fixed window, there is no reset boundary a client can straddle to get a
 * double burst — the window truly slides. The cost is O(n) space per key
 * (one entry per admitted request) and an O(n) scan to evict on every call;
 * fine at demo scale, not what you'd ship for a high-limit production key.
 */
export class SlidingWindowLogInMemory implements RateLimiter {
  readonly limit: number;
  private readonly windowMs: number;
  private readonly clock: Clock;
  private readonly log = new Map<string, number[]>();

  constructor(config: SlidingWindowLogConfig, clock: Clock = new SystemClock()) {
    this.limit = config.limit;
    this.windowMs = config.windowMs;
    this.clock = clock;
  }

  async allow(key: string, now: number = this.clock.now()): Promise<RateLimitResult> {
    const cutoff = now - this.windowMs;
    // Assumes `now` is non-decreasing across calls for a given key, so the
    // log stays sorted and its head is always the oldest surviving entry.
    const timestamps = (this.log.get(key) ?? []).filter((t) => t >= cutoff);

    const allowed = timestamps.length < this.limit;
    if (allowed) timestamps.push(now);
    this.log.set(key, timestamps);

    const oldest = timestamps[0];
    const resetAt = oldest !== undefined ? oldest + this.windowMs : now + this.windowMs;

    return {
      allowed,
      remaining: Math.max(0, this.limit - timestamps.length),
      retryAfter: allowed ? 0 : Math.max(0, Math.ceil((resetAt - now) / 1000)),
      resetAt,
    };
  }
}
