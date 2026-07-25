import type { RedisClient } from "bun";
import type { Clock, RateLimiter, RateLimitResult } from "./types";
import { SystemClock } from "./clock";
import { LuaScript } from "./redis/script-loader";
import leakyBucketLua from "./redis/lua/leaky-bucket.lua" with { type: "text" };

export interface LeakyBucketConfig {
  capacity: number;
  leakPerSec: number;
}

interface BucketState {
  level: number;
  lastLeak: number;
}

/**
 * Leaky bucket, implemented as a meter (not a queue with a background
 * drain worker): each key has a "water level" that leaks down at
 * `leakPerSec` per second. A request adds 1 unit and is admitted only if
 * the level stays at or under `capacity`. This is the mirror image of the
 * token bucket — instead of tokens accumulating up to a ceiling, load
 * accumulates and drains down to a floor — and produces the same steady
 * admission rate, just modeled from the opposite direction.
 */
export class LeakyBucketInMemory implements RateLimiter {
  readonly limit: number; // == capacity; exposed for the RateLimiter interface / headers
  private readonly capacity: number;
  private readonly leakPerSec: number;
  private readonly clock: Clock;
  private readonly state = new Map<string, BucketState>();

  constructor(config: LeakyBucketConfig, clock: Clock = new SystemClock()) {
    this.limit = config.capacity;
    this.capacity = config.capacity;
    this.leakPerSec = config.leakPerSec;
    this.clock = clock;
  }

  async allow(key: string, now: number = this.clock.now()): Promise<RateLimitResult> {
    const existing = this.state.get(key) ?? { level: 0, lastLeak: now };

    // Same clock-skew guard as the token bucket: elapsed time (and thus
    // leaked volume) is clamped at 0, and lastLeak only moves forward.
    const elapsedSec = Math.max(0, (now - existing.lastLeak) / 1000);
    const level = Math.max(0, existing.level - elapsedSec * this.leakPerSec);

    const allowed = level + 1 <= this.capacity;
    const newLevel = allowed ? level + 1 : level;
    const lastLeak = Math.max(existing.lastLeak, now);
    this.state.set(key, { level: newLevel, lastLeak });

    const overflow = Math.max(0, newLevel + (allowed ? 0 : 1) - this.capacity);
    const retryAfter = allowed ? 0 : Math.ceil(overflow / this.leakPerSec);
    const secondsToEmpty = newLevel / this.leakPerSec;

    return {
      allowed,
      remaining: Math.floor(this.capacity - newLevel),
      retryAfter,
      // No natural "window reset" for a bucket; resetAt reports the time
      // it would take to fully drain back to an empty bucket.
      resetAt: now + Math.ceil(secondsToEmpty * 1000),
    };
  }
}

const script = new LuaScript(leakyBucketLua);

/**
 * Redis-backed leaky bucket, atomic via a Lua script run with EVALSHA —
 * see src/limiters/redis/lua/leaky-bucket.lua for what breaks without that
 * atomicity, and the clock-skew test for the elapsed-time clamp this
 * shares with the in-memory version.
 */
export class LeakyBucketRedis implements RateLimiter {
  readonly limit: number;
  private readonly capacity: number;
  private readonly leakPerSec: number;
  private readonly clock: Clock;
  private readonly redis: RedisClient;
  private readonly prefix: string;

  constructor(
    redis: RedisClient,
    config: LeakyBucketConfig & { prefix?: string },
    clock: Clock = new SystemClock(),
  ) {
    this.redis = redis;
    this.limit = config.capacity;
    this.capacity = config.capacity;
    this.leakPerSec = config.leakPerSec;
    this.prefix = config.prefix ?? "lb";
    this.clock = clock;
  }

  async allow(key: string, now: number = this.clock.now()): Promise<RateLimitResult> {
    const redisKey = `${this.prefix}:${key}`;
    const [allowedFlag, levelStr] = (await script.run(
      this.redis,
      [redisKey],
      [now, this.capacity, this.leakPerSec],
    )) as [number, string];

    const allowed = allowedFlag === 1;
    const level = Number(levelStr);

    const overflow = Math.max(0, level + (allowed ? 0 : 1) - this.capacity);
    const retryAfter = allowed ? 0 : Math.ceil(overflow / this.leakPerSec);
    const secondsToEmpty = level / this.leakPerSec;

    return {
      allowed,
      remaining: Math.floor(this.capacity - level),
      retryAfter,
      resetAt: now + Math.ceil(secondsToEmpty * 1000),
    };
  }
}
