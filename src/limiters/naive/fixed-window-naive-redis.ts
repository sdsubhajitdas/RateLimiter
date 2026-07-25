import type { RedisClient } from "bun";
import type { Clock, RateLimiter, RateLimitResult } from "../types";
import { SystemClock } from "../clock";
import type { FixedWindowConfig } from "../fixed-window";

/**
 * Deliberately broken fixed window: same algorithm as FixedWindowRedis, but
 * "read count, decide, increment" as three separate round trips instead of
 * one atomic Lua script. Under concurrent load, many callers can all GET
 * the same pre-increment count, all decide "allowed" locally, and all
 * INCR afterward — over-admitting past `limit`. See
 * tests-naive/naive.test.ts, which demonstrates the race, and
 * src/limiters/fixed-window.ts / src/limiters/redis/lua/fixed-window.lua
 * for the atomic fix this exists to motivate.
 */
export class FixedWindowNaiveRedis implements RateLimiter {
  readonly limit: number;
  private readonly windowMs: number;
  private readonly clock: Clock;
  private readonly redis: RedisClient;
  private readonly prefix: string;

  constructor(
    redis: RedisClient,
    config: FixedWindowConfig & { prefix?: string },
    clock: Clock = new SystemClock(),
  ) {
    this.redis = redis;
    this.limit = config.limit;
    this.windowMs = config.windowMs;
    this.prefix = config.prefix ?? "fw-naive";
    this.clock = clock;
  }

  async allow(key: string, now: number = this.clock.now()): Promise<RateLimitResult> {
    const windowStart = Math.floor(now / this.windowMs) * this.windowMs;
    const redisKey = `${this.prefix}:${key}:${windowStart}`;

    // The race: the admission decision is made from a count that a
    // concurrent caller can increment before this call's own INCR lands.
    const raw = await this.redis.get(redisKey);
    const countBefore = raw === null ? 0 : Number(raw);
    const allowed = countBefore < this.limit;

    const count = await this.redis.incr(redisKey);
    if (count === 1) {
      await this.redis.pexpire(redisKey, this.windowMs);
    }

    const resetAt = windowStart + this.windowMs;

    return {
      allowed,
      remaining: Math.max(0, this.limit - count),
      retryAfter: allowed ? 0 : Math.ceil((resetAt - now) / 1000),
      resetAt,
    };
  }
}
