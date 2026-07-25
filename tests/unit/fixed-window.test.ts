import { describe, expect, it } from "bun:test";
import { FixedWindowInMemory } from "../../src/limiters/fixed-window";
import { ManualClock } from "../helpers/manual-clock";

describe("FixedWindowInMemory", () => {
  it("allows exactly `limit` requests within a window and denies the next", async () => {
    const clock = new ManualClock(0);
    const limiter = new FixedWindowInMemory({ limit: 5, windowMs: 1000 }, clock);

    for (let i = 0; i < 5; i++) {
      const result = await limiter.allow("k");
      expect(result.allowed).toBe(true);
      expect(result.remaining).toBe(5 - (i + 1));
    }

    const denied = await limiter.allow("k");
    expect(denied.allowed).toBe(false);
    expect(denied.remaining).toBe(0);
  });

  it("resets the count once a new window starts", async () => {
    const clock = new ManualClock(0);
    const limiter = new FixedWindowInMemory({ limit: 2, windowMs: 1000 }, clock);

    expect((await limiter.allow("k")).allowed).toBe(true);
    expect((await limiter.allow("k")).allowed).toBe(true);
    expect((await limiter.allow("k")).allowed).toBe(false);

    clock.set(1000); // exactly the next window
    const result = await limiter.allow("k");
    expect(result.allowed).toBe(true);
    expect(result.remaining).toBe(1);
  });

  it("keeps separate counters per key", async () => {
    const limiter = new FixedWindowInMemory({ limit: 1, windowMs: 1000 }, new ManualClock(0));

    expect((await limiter.allow("a")).allowed).toBe(true);
    expect((await limiter.allow("a")).allowed).toBe(false);
    expect((await limiter.allow("b")).allowed).toBe(true);
  });

  it("reports retryAfter as the time remaining until the window resets", async () => {
    const clock = new ManualClock(200);
    const limiter = new FixedWindowInMemory({ limit: 1, windowMs: 1000 }, clock);

    await limiter.allow("k");
    const denied = await limiter.allow("k");

    expect(denied.allowed).toBe(false);
    expect(denied.resetAt).toBe(1000);
    expect(denied.retryAfter).toBe(Math.ceil((1000 - 200) / 1000));
  });
});
