import { afterAll, describe, expect, it } from "bun:test";
import { LeakyBucketRedis } from "../../src/limiters/leaky-bucket";
import { createTestRedis, uniqueKey } from "../helpers/redis-test-client";

describe("LeakyBucketRedis", () => {
  const redis = createTestRedis();
  afterAll(async () => {
    await redis.close();
  });

  it("allows a burst up to capacity, then denies", async () => {
    const limiter = new LeakyBucketRedis(redis, { capacity: 5, leakPerSec: 1 });
    const key = uniqueKey("lb");

    for (let i = 0; i < 5; i++) {
      expect((await limiter.allow(key, 0)).allowed).toBe(true);
    }
    const denied = await limiter.allow(key, 0);
    expect(denied.allowed).toBe(false);
    expect(denied.remaining).toBe(0);
  });

  it("leaks at the configured rate without drifting over a long run", async () => {
    const limiter = new LeakyBucketRedis(redis, { capacity: 10, leakPerSec: 10 });
    const key = uniqueKey("lb");

    for (let i = 0; i < 10; i++) {
      await limiter.allow(key, 0);
    }

    let now = 0;
    for (let i = 1; i <= 200; i++) {
      now += 100;
      const result = await limiter.allow(key, now);
      expect(result.allowed).toBe(true);
      expect(result.remaining).toBeGreaterThanOrEqual(0);
      expect(result.remaining).toBeLessThanOrEqual(10);
    }
  });

  it("clamps the leak at empty instead of going negative", async () => {
    const limiter = new LeakyBucketRedis(redis, { capacity: 10, leakPerSec: 10 });
    const key = uniqueKey("lb");

    await limiter.allow(key, 0); // level: 0 -> 1
    const result = await limiter.allow(key, 1000 * 1000); // far more than enough to drain to empty
    expect(result.allowed).toBe(true);
    expect(result.remaining).toBe(9); // capacity(10) - 1, from an empty bucket
  });

  it("reports retryAfter as the time needed to leak enough for one more unit", async () => {
    const limiter = new LeakyBucketRedis(redis, { capacity: 1, leakPerSec: 2 });
    const key = uniqueKey("lb");

    await limiter.allow(key, 0); // fills the single slot
    const denied = await limiter.allow(key, 0);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfter).toBe(1); // ceil(1 unit / 2 per sec) = 1s

    const result = await limiter.allow(key, 500); // exactly enough time to leak 1 unit at 2/sec
    expect(result.allowed).toBe(true);
  });

  it("never lets an out-of-order (skewed) earlier `now` erase already-leaked volume", async () => {
    const limiter = new LeakyBucketRedis(redis, { capacity: 10, leakPerSec: 10 });
    const key = uniqueKey("lb");

    await limiter.allow(key, 1000); // level: 0 -> 1, lastLeak advances to 1000

    const skewed = await limiter.allow(key, 500);
    expect(skewed.allowed).toBe(true);
    expect(skewed.remaining).toBe(8); // level 1 -> 2, no phantom leak

    const after = await limiter.allow(key, 1100);
    expect(after.remaining).toBeCloseTo(8, 1); // ~0.1s * 10/s leak, minus 1
  });
});
