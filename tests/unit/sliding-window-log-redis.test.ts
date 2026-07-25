import { afterAll, describe, expect, it } from "bun:test";
import { SlidingWindowLogRedis } from "../../src/limiters/sliding-window-log";
import { createTestRedis, uniqueKey } from "../helpers/redis-test-client";

describe("SlidingWindowLogRedis", () => {
  const redis = createTestRedis();
  afterAll(async () => {
    await redis.close();
  });

  it("allows exactly `limit` requests within a window and denies the next", async () => {
    const limiter = new SlidingWindowLogRedis(redis, { limit: 3, windowMs: 1000 });
    const key = uniqueKey("swl");

    expect((await limiter.allow(key, 0)).allowed).toBe(true);
    expect((await limiter.allow(key, 0)).allowed).toBe(true);
    expect((await limiter.allow(key, 0)).allowed).toBe(true);

    const denied = await limiter.allow(key, 0);
    expect(denied.allowed).toBe(false);
    expect(denied.remaining).toBe(0);
  });

  it("admits a new request only once the oldest one ages out of the window", async () => {
    const limiter = new SlidingWindowLogRedis(redis, { limit: 2, windowMs: 1000 });
    const key = uniqueKey("swl");

    await limiter.allow(key, 0); // t=0
    await limiter.allow(key, 400); // t=400
    expect((await limiter.allow(key, 500)).allowed).toBe(false); // both still in window

    expect((await limiter.allow(key, 999)).allowed).toBe(false); // t=0 entry not yet expired

    const result = await limiter.allow(key, 1001); // t=0 entry now older than windowMs
    expect(result.allowed).toBe(true);
  });

  it("does not allow a true sliding window to double-admit across a boundary", async () => {
    const limiter = new SlidingWindowLogRedis(redis, { limit: 1, windowMs: 1000 });
    const key = uniqueKey("swl");

    expect((await limiter.allow(key, 999)).allowed).toBe(true);
    expect((await limiter.allow(key, 1001)).allowed).toBe(false); // 2ms later, straddling a would-be fixed-window boundary
  });

  it("reports retryAfter as the time until the oldest entry expires", async () => {
    const limiter = new SlidingWindowLogRedis(redis, { limit: 1, windowMs: 1000 });
    const key = uniqueKey("swl");

    await limiter.allow(key, 0); // oldest entry at t=0, expires at t=1000
    const denied = await limiter.allow(key, 300);

    expect(denied.allowed).toBe(false);
    expect(denied.resetAt).toBe(1000);
    expect(denied.retryAfter).toBe(Math.ceil((1000 - 300) / 1000));
  });

  it("admits two distinct requests landing on the exact same millisecond", async () => {
    // The Lua script disambiguates same-score ZADD members with a random
    // suffix; without that, the second add would just update the first
    // member's score instead of inserting a new entry, silently
    // undercounting concurrent requests at identical timestamps.
    const limiter = new SlidingWindowLogRedis(redis, { limit: 2, windowMs: 1000 });
    const key = uniqueKey("swl");

    expect((await limiter.allow(key, 500)).allowed).toBe(true);
    expect((await limiter.allow(key, 500)).allowed).toBe(true);
    expect((await limiter.allow(key, 500)).allowed).toBe(false);
  });
});
