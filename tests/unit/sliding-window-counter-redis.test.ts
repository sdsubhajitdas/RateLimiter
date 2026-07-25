import { afterAll, describe, expect, it } from "bun:test";
import { SlidingWindowCounterRedis } from "../../src/limiters/sliding-window-counter";
import { createTestRedis, uniqueKey } from "../helpers/redis-test-client";

describe("SlidingWindowCounterRedis", () => {
  const redis = createTestRedis();
  afterAll(async () => {
    await redis.close();
  });

  it("allows exactly `limit` requests within a single window", async () => {
    const limiter = new SlidingWindowCounterRedis(redis, { limit: 10, windowMs: 1000 });
    const key = uniqueKey("swc");

    for (let i = 0; i < 10; i++) {
      expect((await limiter.allow(key, 500)).allowed).toBe(true);
    }
    expect((await limiter.allow(key, 500)).allowed).toBe(false);
  });

  it("blends the previous window's count in proportion to elapsed time", async () => {
    // Fill the first window (limit=10) completely at t=999.
    const limiter = new SlidingWindowCounterRedis(redis, { limit: 10, windowMs: 1000 });
    const key = uniqueKey("swc");
    for (let i = 0; i < 10; i++) {
      expect((await limiter.allow(key, 999)).allowed).toBe(true);
    }

    // 2ms later, into the next window: elapsedFraction=0.001, so the
    // estimate is 10*0.999 + 0 = 9.99 (< 10) for the first request of the
    // new window, then 10*0.999 + 1 = 10.99 (>= 10) for the next.
    const first = await limiter.allow(key, 1001);
    expect(first.allowed).toBe(true);

    const second = await limiter.allow(key, 1001);
    expect(second.allowed).toBe(false);
  });

  it("drops the previous window's weight to 0 when more than one window has elapsed", async () => {
    const limiter = new SlidingWindowCounterRedis(redis, { limit: 10, windowMs: 1000 });
    const key = uniqueKey("swc");
    for (let i = 0; i < 5; i++) {
      await limiter.allow(key, 100);
    }

    // Two full windows later, not the one immediately after: previousCount
    // should be 0, not the stale count=5, so a full 10 requests fit before
    // the estimate reaches the limit, exactly as if the earlier window
    // never happened.
    const result = await limiter.allow(key, 3000);
    expect(result.allowed).toBe(true);
    for (let i = 0; i < 9; i++) {
      expect((await limiter.allow(key, 3000)).allowed).toBe(true);
    }
    expect((await limiter.allow(key, 3000)).allowed).toBe(false);
  });
});
