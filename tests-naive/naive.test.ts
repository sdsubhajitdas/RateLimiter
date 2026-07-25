import { afterAll, describe, expect, it } from "bun:test";
import { FixedWindowNaiveRedis } from "../src/limiters/naive/fixed-window-naive-redis";
import { FixedWindowRedis } from "../src/limiters/fixed-window";
import { createTestRedis, uniqueKey } from "../tests/helpers/redis-test-client";

// Same scenario as tests/concurrency.test.ts — CONCURRENCY requests fired
// at once against a limit of LIMIT — but here against the naive
// GET-then-INCR implementation instead of the atomic Lua one. This test is
// *expected* to show over-admission; that's the point, not a bug in the
// test. See src/limiters/naive/fixed-window-naive-redis.ts for the race and
// src/limiters/redis/lua/fixed-window.lua for the fix.
const CONCURRENCY = 50;
const LIMIT = 10;

describe("FixedWindowNaiveRedis: read-decide-write race", () => {
  const redis = createTestRedis();
  afterAll(async () => {
    await redis.close();
  });

  it("over-admits past `limit` under concurrent requests", async () => {
    const limiter = new FixedWindowNaiveRedis(redis, { limit: LIMIT, windowMs: 1000 });
    const key = uniqueKey("fw-naive");

    const results = await Promise.all(
      Array.from({ length: CONCURRENCY }, () => limiter.allow(key, 0)),
    );
    const allowed = results.filter((r) => r.allowed).length;

    // Every concurrent caller's GET races every other caller's INCR: with
    // no requests admitted yet, every one of the CONCURRENCY callers reads
    // count=0 and decides "allowed" before any of them has written back.
    expect(allowed).toBeGreaterThan(LIMIT);
  });

  it("the atomic Lua version does not have this problem, under the same load", async () => {
    const limiter = new FixedWindowRedis(redis, { limit: LIMIT, windowMs: 1000 });
    const key = uniqueKey("fw-atomic");

    const results = await Promise.all(
      Array.from({ length: CONCURRENCY }, () => limiter.allow(key, 0)),
    );
    const allowed = results.filter((r) => r.allowed).length;

    expect(allowed).toBe(LIMIT);
  });
});
