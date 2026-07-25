import { describe, expect, it } from "bun:test";
import { SlidingWindowCounterInMemory } from "../../src/limiters/sliding-window-counter";
import { ManualClock } from "../helpers/manual-clock";

describe("SlidingWindowCounterInMemory", () => {
  it("allows exactly `limit` requests within a single window", async () => {
    const clock = new ManualClock(500);
    const limiter = new SlidingWindowCounterInMemory({ limit: 10, windowMs: 1000 }, clock);

    for (let i = 0; i < 10; i++) {
      expect((await limiter.allow("k")).allowed).toBe(true);
    }
    expect((await limiter.allow("k")).allowed).toBe(false);
  });

  it("blends the previous window's count in proportion to elapsed time", async () => {
    // Fill the first window (limit=10) completely at t=999.
    const clock = new ManualClock(999);
    const limiter = new SlidingWindowCounterInMemory({ limit: 10, windowMs: 1000 }, clock);
    for (let i = 0; i < 10; i++) {
      expect((await limiter.allow("k")).allowed).toBe(true);
    }

    // 2ms later, into the next window: elapsedFraction=0.001, so the
    // estimate is 10*0.999 + 0 = 9.99 (< 10) for the first request of the
    // new window, then 10*0.999 + 1 = 10.99 (>= 10) for the next.
    clock.set(1001);
    const first = await limiter.allow("k");
    expect(first.allowed).toBe(true);

    const second = await limiter.allow("k");
    expect(second.allowed).toBe(false);
  });

  it("drops the previous window's weight to 0 when more than one window has elapsed", async () => {
    const clock = new ManualClock(100);
    const limiter = new SlidingWindowCounterInMemory({ limit: 10, windowMs: 1000 }, clock);
    for (let i = 0; i < 5; i++) {
      await limiter.allow("k");
    }

    clock.set(3000); // two full windows later, not the one immediately after
    const result = await limiter.allow("k");
    expect(result.allowed).toBe(true);
    // previousCount should be 0, not the stale count=5 — so a full 10
    // requests (this one plus 9 more) fit before the estimate reaches the
    // limit, exactly as if the earlier window never happened.
    for (let i = 0; i < 9; i++) {
      expect((await limiter.allow("k")).allowed).toBe(true);
    }
    expect((await limiter.allow("k")).allowed).toBe(false);
  });
});
