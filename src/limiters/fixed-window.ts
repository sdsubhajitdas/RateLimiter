import type { Clock, RateLimiter, RateLimitResult } from "./types";
import { SystemClock } from "./clock";

export interface FixedWindowConfig {
  limit: number;
  windowMs: number;
}

interface WindowState {
  windowStart: number;
  count: number;
}

/**
 * Fixed window counter: divides time into non-overlapping windows of
 * `windowMs` and counts requests per window, resetting to 0 at each boundary.
 *
 * Cheap and simple, but a client can send `limit` requests at the very end of
 * one window and another `limit` at the very start of the next, admitting up
 * to 2x `limit` within a short span that straddles the boundary. See
 * tests/boundary-burst.test.ts.
 */
export class FixedWindowInMemory implements RateLimiter {
  readonly limit: number;
  private readonly windowMs: number;
  private readonly clock: Clock;
  private readonly state = new Map<string, WindowState>();

  constructor(config: FixedWindowConfig, clock: Clock = new SystemClock()) {
    this.limit = config.limit;
    this.windowMs = config.windowMs;
    this.clock = clock;
  }

  async allow(key: string, now: number = this.clock.now()): Promise<RateLimitResult> {
    const windowStart = Math.floor(now / this.windowMs) * this.windowMs;
    const existing = this.state.get(key);

    const count = existing?.windowStart === windowStart ? existing.count + 1 : 1;
    this.state.set(key, { windowStart, count });

    const allowed = count <= this.limit;
    const resetAt = windowStart + this.windowMs;

    return {
      allowed,
      remaining: Math.max(0, this.limit - count),
      retryAfter: allowed ? 0 : Math.ceil((resetAt - now) / 1000),
      resetAt,
    };
  }
}
