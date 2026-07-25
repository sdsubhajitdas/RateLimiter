import { afterAll, describe, expect, it } from "bun:test";
import { TokenBucketRedis } from "../../src/limiters/token-bucket";
import { createTestRedis, uniqueKey } from "../helpers/redis-test-client";

describe("TokenBucketRedis", () => {
  const redis = createTestRedis();
  afterAll(async () => {
    await redis.close();
  });

  it("allows a burst up to capacity, then denies", async () => {
    const limiter = new TokenBucketRedis(redis, { capacity: 5, refillPerSec: 1 });
    const key = uniqueKey("tb");

    for (let i = 0; i < 5; i++) {
      expect((await limiter.allow(key, 0)).allowed).toBe(true);
    }
    const denied = await limiter.allow(key, 0);
    expect(denied.allowed).toBe(false);
    expect(denied.remaining).toBe(0);
  });

  it("refills at the configured rate without drifting over a long run", async () => {
    // Same intent as the in-memory drift test, at 200 simulated steps
    // rather than 1000 — each step here is a real Redis round trip.
    const limiter = new TokenBucketRedis(redis, { capacity: 10, refillPerSec: 10 });
    const key = uniqueKey("tb");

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

  it("clamps refill at capacity instead of accumulating unbounded tokens", async () => {
    const limiter = new TokenBucketRedis(redis, { capacity: 10, refillPerSec: 10 });
    const key = uniqueKey("tb");

    await limiter.allow(key, 0); // tokens: 10 -> 9
    const result = await limiter.allow(key, 1000 * 1000); // far more than enough to overfill if unclamped
    expect(result.allowed).toBe(true);
    expect(result.remaining).toBe(9); // capacity(10) - 1, not more
  });

  it("reports retryAfter as the time needed to earn exactly one token", async () => {
    const limiter = new TokenBucketRedis(redis, { capacity: 1, refillPerSec: 2 });
    const key = uniqueKey("tb");

    await limiter.allow(key, 0); // drains the single token
    const denied = await limiter.allow(key, 0);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfter).toBe(1); // ceil(1 token / 2 per sec) = 1s

    const result = await limiter.allow(key, 500); // exactly enough time for 1 token at 2/sec
    expect(result.allowed).toBe(true);
  });

  it("never lets an out-of-order (skewed) earlier `now` erase already-earned tokens", async () => {
    const limiter = new TokenBucketRedis(redis, { capacity: 10, refillPerSec: 10 });
    const key = uniqueKey("tb");

    await limiter.allow(key, 1000); // consumes 1 token, lastRefill advances to 1000

    // A second "node" with a clock running behind calls in with an earlier
    // `now`. Elapsed time against the stored lastRefill must clamp to 0.
    const skewed = await limiter.allow(key, 500);
    expect(skewed.allowed).toBe(true);
    expect(skewed.remaining).toBe(8); // 9 - 1, no phantom refill or loss

    const after = await limiter.allow(key, 1100);
    expect(after.remaining).toBeCloseTo(8, 1); // ~0.1s * 10/s refill, minus 1
  });
});
