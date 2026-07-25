import type { RedisClient } from "bun";
import type { Clock, RateLimiter, RateLimitResult } from "./types";
import { SystemClock } from "./clock";
import { LuaScript } from "./redis/script-loader";
import slidingWindowCounterLua from "./redis/lua/sliding-window-counter.lua" with { type: "text" };

export interface SlidingWindowCounterConfig {
  limit: number;
  windowMs: number;
}

interface CounterState {
  windowStart: number;
  count: number;
  previousCount: number;
}

/**
 * Sliding window counter: a cheap approximation of the sliding window log.
 * Keeps a count for the current fixed window plus the count from the
 * immediately preceding one, and estimates the request rate over the
 * trailing `windowMs` as a linear blend of the two:
 *
 *   estimate = previousCount * (1 - elapsedFraction) + currentCount
 *
 * where elapsedFraction is how far into the current window `now` falls.
 * This assumes requests were spread evenly through the previous window,
 * which is only ever approximately true — but it's O(1) space per key
 * instead of the log's O(n), and it closes almost all of the fixed window's
 * boundary-burst gap (see tests/boundary-burst.test.ts).
 */
export class SlidingWindowCounterInMemory implements RateLimiter {
  readonly limit: number;
  private readonly windowMs: number;
  private readonly clock: Clock;
  private readonly state = new Map<string, CounterState>();

  constructor(config: SlidingWindowCounterConfig, clock: Clock = new SystemClock()) {
    this.limit = config.limit;
    this.windowMs = config.windowMs;
    this.clock = clock;
  }

  async allow(key: string, now: number = this.clock.now()): Promise<RateLimitResult> {
    const windowStart = Math.floor(now / this.windowMs) * this.windowMs;
    const existing = this.state.get(key);

    let state: CounterState;
    if (!existing) {
      state = { windowStart, count: 0, previousCount: 0 };
    } else if (existing.windowStart === windowStart) {
      state = existing;
    } else {
      const rolledOverExactlyOneWindow = windowStart - existing.windowStart === this.windowMs;
      state = {
        windowStart,
        count: 0,
        previousCount: rolledOverExactlyOneWindow ? existing.count : 0,
      };
    }

    const elapsedFraction = (now - windowStart) / this.windowMs;
    const estimateBefore = state.previousCount * (1 - elapsedFraction) + state.count;
    const allowed = estimateBefore < this.limit;
    if (allowed) state.count += 1;
    this.state.set(key, state);

    const estimateAfter = state.previousCount * (1 - elapsedFraction) + state.count;
    const resetAt = windowStart + this.windowMs;

    return {
      allowed,
      remaining: Math.max(0, Math.floor(this.limit - estimateAfter)),
      // Conservative: waits for the current window to fully close rather
      // than solving for the exact moment the weighted estimate drops under
      // `limit`. The blend makes that solvable, but it adds noise for
      // little teaching value here.
      retryAfter: allowed ? 0 : Math.max(0, Math.ceil((resetAt - now) / 1000)),
      resetAt,
    };
  }
}

const script = new LuaScript(slidingWindowCounterLua);

/**
 * Redis-backed sliding window counter, atomic via a Lua script run with
 * EVALSHA — see src/limiters/redis/lua/sliding-window-counter.lua for what
 * breaks without that atomicity. State lives in a hash instead of a plain
 * object.
 */
export class SlidingWindowCounterRedis implements RateLimiter {
  readonly limit: number;
  private readonly windowMs: number;
  private readonly clock: Clock;
  private readonly redis: RedisClient;
  private readonly prefix: string;

  constructor(
    redis: RedisClient,
    config: SlidingWindowCounterConfig & { prefix?: string },
    clock: Clock = new SystemClock(),
  ) {
    this.redis = redis;
    this.limit = config.limit;
    this.windowMs = config.windowMs;
    this.prefix = config.prefix ?? "swc";
    this.clock = clock;
  }

  async allow(key: string, now: number = this.clock.now()): Promise<RateLimitResult> {
    const redisKey = `${this.prefix}:${key}`;
    const [allowedFlag, count, prev, windowStart] = (await script.run(
      this.redis,
      [redisKey],
      [now, this.windowMs, this.limit],
    )) as [number, number, number, number];

    const allowed = allowedFlag === 1;
    const elapsedFraction = (now - windowStart) / this.windowMs;
    const estimateAfter = prev * (1 - elapsedFraction) + count;
    const resetAt = windowStart + this.windowMs;

    return {
      allowed,
      remaining: Math.max(0, Math.floor(this.limit - estimateAfter)),
      retryAfter: allowed ? 0 : Math.max(0, Math.ceil((resetAt - now) / 1000)),
      resetAt,
    };
  }
}
