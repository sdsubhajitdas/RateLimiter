import { afterAll, describe, expect, it } from "bun:test";
import { FixedWindowRedis } from "../../src/limiters/fixed-window";
import { createTestRedis, uniqueKey } from "../helpers/redis-test-client";

describe("FixedWindowRedis", () => {
  const redis = createTestRedis();
  afterAll(async () => {
    await redis.close();
  });

  it("allows exactly `limit` requests within a window and denies the next", async () => {
    const limiter = new FixedWindowRedis(redis, { limit: 5, windowMs: 1000 });
    const key = uniqueKey("fw");

    for (let i = 0; i < 5; i++) {
      const result = await limiter.allow(key, 0);
      expect(result.allowed).toBe(true);
      expect(result.remaining).toBe(5 - (i + 1));
    }

    const denied = await limiter.allow(key, 0);
    expect(denied.allowed).toBe(false);
    expect(denied.remaining).toBe(0);
  });

  it("resets the count once a new window starts", async () => {
    const limiter = new FixedWindowRedis(redis, { limit: 2, windowMs: 1000 });
    const key = uniqueKey("fw");

    expect((await limiter.allow(key, 0)).allowed).toBe(true);
    expect((await limiter.allow(key, 0)).allowed).toBe(true);
    expect((await limiter.allow(key, 0)).allowed).toBe(false);

    const result = await limiter.allow(key, 1000); // exactly the next window
    expect(result.allowed).toBe(true);
    expect(result.remaining).toBe(1);
  });

  it("keeps separate counters per key", async () => {
    const limiter = new FixedWindowRedis(redis, { limit: 1, windowMs: 1000 });
    const a = uniqueKey("fw");
    const b = uniqueKey("fw");

    expect((await limiter.allow(a, 0)).allowed).toBe(true);
    expect((await limiter.allow(a, 0)).allowed).toBe(false);
    expect((await limiter.allow(b, 0)).allowed).toBe(true);
  });

  it("reports retryAfter as the time remaining until the window resets", async () => {
    const limiter = new FixedWindowRedis(redis, { limit: 1, windowMs: 1000 });
    const key = uniqueKey("fw");

    await limiter.allow(key, 200);
    const denied = await limiter.allow(key, 200);

    expect(denied.allowed).toBe(false);
    expect(denied.resetAt).toBe(1000);
    expect(denied.retryAfter).toBe(Math.ceil((1000 - 200) / 1000));
  });

  it("self-cleans via TTL instead of leaking a key per window forever", async () => {
    const limiter = new FixedWindowRedis(redis, { limit: 1, windowMs: 1000, prefix: "fw-ttl" });
    const key = uniqueKey("fw");
    await limiter.allow(key, 0);

    const ttl = await redis.pttl(`fw-ttl:${key}:0`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(1000);
  });
});
