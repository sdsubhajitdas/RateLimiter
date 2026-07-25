import type { RedisClient } from "bun";
import type { Clock, RateLimiter, RateLimitResult } from "./types";
import { SystemClock } from "./clock";
import { LuaScript } from "./redis/script-loader";
import tokenBucketLua from "./redis/lua/token-bucket.lua" with { type: "text" };

export interface TokenBucketConfig {
  capacity: number;
  refillPerSec: number;
}

interface BucketState {
  tokens: number;
  lastRefill: number;
}

/**
 * Token bucket: a bucket holds up to `capacity` tokens and refills at
 * `refillPerSec` tokens/second. Each request costs 1 token; requests are
 * denied when the bucket is empty. Bursts up to `capacity` are admitted
 * immediately (no artificial per-window ceiling like the window-based
 * algorithms), then admission settles to the steady refill rate.
 */
export class TokenBucketInMemory implements RateLimiter {
  readonly limit: number; // == capacity; exposed for the RateLimiter interface / headers
  private readonly capacity: number;
  private readonly refillPerSec: number;
  private readonly clock: Clock;
  private readonly state = new Map<string, BucketState>();

  constructor(config: TokenBucketConfig, clock: Clock = new SystemClock()) {
    this.limit = config.capacity;
    this.capacity = config.capacity;
    this.refillPerSec = config.refillPerSec;
    this.clock = clock;
  }

  async allow(key: string, now: number = this.clock.now()): Promise<RateLimitResult> {
    const existing = this.state.get(key) ?? { tokens: this.capacity, lastRefill: now };

    // Clamp elapsed time at 0: a `now` older than the last recorded refill
    // (e.g. a second node whose clock runs slightly behind) must never earn
    // negative tokens. `lastRefill` itself only ever moves forward for the
    // same reason — see the clock-skew test.
    const elapsedSec = Math.max(0, (now - existing.lastRefill) / 1000);
    const tokens = Math.min(this.capacity, existing.tokens + elapsedSec * this.refillPerSec);

    const allowed = tokens >= 1;
    const remainingTokens = allowed ? tokens - 1 : tokens;
    const lastRefill = Math.max(existing.lastRefill, now);
    this.state.set(key, { tokens: remainingTokens, lastRefill });

    const deficitToOneToken = Math.max(0, 1 - remainingTokens);
    const retryAfter = allowed ? 0 : Math.ceil(deficitToOneToken / this.refillPerSec);
    const secondsToFull = (this.capacity - remainingTokens) / this.refillPerSec;

    return {
      allowed,
      remaining: Math.floor(remainingTokens),
      retryAfter,
      // No natural "window reset" for a bucket; resetAt reports the time
      // it would take to refill from here back to full capacity.
      resetAt: now + Math.ceil(secondsToFull * 1000),
    };
  }
}

const script = new LuaScript(tokenBucketLua);

/**
 * Redis-backed token bucket, atomic via a Lua script run with EVALSHA —
 * see src/limiters/redis/lua/token-bucket.lua for what breaks without that
 * atomicity, and the clock-skew test for the elapsed-time clamp this
 * shares with the in-memory version.
 */
export class TokenBucketRedis implements RateLimiter {
  readonly limit: number;
  private readonly capacity: number;
  private readonly refillPerSec: number;
  private readonly clock: Clock;
  private readonly redis: RedisClient;
  private readonly prefix: string;

  constructor(
    redis: RedisClient,
    config: TokenBucketConfig & { prefix?: string },
    clock: Clock = new SystemClock(),
  ) {
    this.redis = redis;
    this.limit = config.capacity;
    this.capacity = config.capacity;
    this.refillPerSec = config.refillPerSec;
    this.prefix = config.prefix ?? "tb";
    this.clock = clock;
  }

  async allow(key: string, now: number = this.clock.now()): Promise<RateLimitResult> {
    const redisKey = `${this.prefix}:${key}`;
    const [allowedFlag, tokensStr] = (await script.run(
      this.redis,
      [redisKey],
      [now, this.capacity, this.refillPerSec],
    )) as [number, string];

    const allowed = allowedFlag === 1;
    const tokens = Number(tokensStr);

    const deficitToOneToken = Math.max(0, 1 - tokens);
    const retryAfter = allowed ? 0 : Math.ceil(deficitToOneToken / this.refillPerSec);
    const secondsToFull = (this.capacity - tokens) / this.refillPerSec;

    return {
      allowed,
      remaining: Math.floor(tokens),
      retryAfter,
      resetAt: now + Math.ceil(secondsToFull * 1000),
    };
  }
}
