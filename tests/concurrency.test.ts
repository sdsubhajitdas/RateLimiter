import { afterAll, describe, expect, it } from "bun:test";
import { FixedWindowRedis } from "../src/limiters/fixed-window";
import { LeakyBucketRedis } from "../src/limiters/leaky-bucket";
import { SlidingWindowCounterRedis } from "../src/limiters/sliding-window-counter";
import { SlidingWindowLogRedis } from "../src/limiters/sliding-window-log";
import { TokenBucketRedis } from "../src/limiters/token-bucket";
import type { RateLimiter } from "../src/limiters/types";
import { createTestRedis, uniqueKey } from "./helpers/redis-test-client";

// Every Redis limiter is one Lua script, so Redis runs "read state, decide,
// write state" as a single atomic unit with no other client's script able
// to interleave mid-decision. Firing many concurrent requests at the same
// key proves that holds: without it, concurrent callers would all read the
// same pre-write state, all decide "allowed", and all write, over-admitting
// past `limit`. See each algorithm's .lua file for the specific race this
// closes.
const CONCURRENCY = 50;
const LIMIT = 10;

async function fireConcurrently(limiter: RateLimiter, key: string, now: number): Promise<number> {
  const results = await Promise.all(
    Array.from({ length: CONCURRENCY }, () => limiter.allow(key, now)),
  );
  return results.filter((r) => r.allowed).length;
}

describe("Redis concurrency: atomic Lua scripts admit exactly `limit`", () => {
  const redis = createTestRedis();
  afterAll(async () => {
    await redis.close();
  });

  it("fixed window", async () => {
    const limiter = new FixedWindowRedis(redis, { limit: LIMIT, windowMs: 1000 });
    const allowed = await fireConcurrently(limiter, uniqueKey("fw"), 0);
    expect(allowed).toBe(LIMIT);
  });

  it("token bucket", async () => {
    const limiter = new TokenBucketRedis(redis, { capacity: LIMIT, refillPerSec: 1 });
    const allowed = await fireConcurrently(limiter, uniqueKey("tb"), 0);
    expect(allowed).toBe(LIMIT);
  });

  it("leaky bucket", async () => {
    const limiter = new LeakyBucketRedis(redis, { capacity: LIMIT, leakPerSec: 1 });
    const allowed = await fireConcurrently(limiter, uniqueKey("lb"), 0);
    expect(allowed).toBe(LIMIT);
  });

  it("sliding window counter", async () => {
    const limiter = new SlidingWindowCounterRedis(redis, { limit: LIMIT, windowMs: 1000 });
    const allowed = await fireConcurrently(limiter, uniqueKey("swc"), 500);
    expect(allowed).toBe(LIMIT);
  });

  it("sliding window log", async () => {
    const limiter = new SlidingWindowLogRedis(redis, { limit: LIMIT, windowMs: 1000 });
    const allowed = await fireConcurrently(limiter, uniqueKey("swl"), 0);
    expect(allowed).toBe(LIMIT);
  });
});
