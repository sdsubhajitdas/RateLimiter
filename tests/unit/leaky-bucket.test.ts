import { describe, expect, it } from "bun:test";
import { LeakyBucketInMemory } from "../../src/limiters/leaky-bucket";
import { ManualClock } from "../helpers/manual-clock";

describe("LeakyBucketInMemory", () => {
  it("allows a burst up to capacity, then denies", async () => {
    const clock = new ManualClock(0);
    const limiter = new LeakyBucketInMemory({ capacity: 5, leakPerSec: 1 }, clock);

    for (let i = 0; i < 5; i++) {
      expect((await limiter.allow("k")).allowed).toBe(true);
    }
    const denied = await limiter.allow("k");
    expect(denied.allowed).toBe(false);
    expect(denied.remaining).toBe(0);
  });

  it("leaks at the configured rate without drifting over a long run", async () => {
    const clock = new ManualClock(0);
    const limiter = new LeakyBucketInMemory({ capacity: 10, leakPerSec: 10 }, clock);

    for (let i = 0; i < 10; i++) {
      await limiter.allow("k");
    }

    for (let i = 1; i <= 1000; i++) {
      clock.advance(100);
      const result = await limiter.allow("k");
      expect(result.allowed).toBe(true);
      expect(result.remaining).toBeGreaterThanOrEqual(0);
      expect(result.remaining).toBeLessThanOrEqual(10);
    }
  });

  it("clamps the leak at empty instead of going negative", async () => {
    const clock = new ManualClock(0);
    const limiter = new LeakyBucketInMemory({ capacity: 10, leakPerSec: 10 }, clock);

    await limiter.allow("k"); // level: 0 -> 1
    clock.advance(1000 * 1000); // far more than enough to drain to empty

    const result = await limiter.allow("k");
    expect(result.allowed).toBe(true);
    expect(result.remaining).toBe(9); // capacity(10) - 1, from an empty bucket
  });

  it("reports retryAfter as the time needed to leak enough for one more unit", async () => {
    const clock = new ManualClock(0);
    const limiter = new LeakyBucketInMemory({ capacity: 1, leakPerSec: 2 }, clock);

    await limiter.allow("k"); // fills the single slot
    const denied = await limiter.allow("k");
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfter).toBe(1); // ceil(1 unit / 2 per sec) = 1s

    clock.advance(500); // exactly enough time to leak 1 unit at 2/sec
    const result = await limiter.allow("k");
    expect(result.allowed).toBe(true);
  });

  it("never lets an out-of-order (skewed) earlier `now` erase already-leaked volume", async () => {
    const clock = new ManualClock(0);
    const limiter = new LeakyBucketInMemory({ capacity: 10, leakPerSec: 10 }, clock);

    await limiter.allow("k", 1000); // level: 0 -> 1, lastLeak advances to 1000

    const skewed = await limiter.allow("k", 500);
    expect(skewed.allowed).toBe(true);
    expect(skewed.remaining).toBe(8); // level 1 -> 2, no phantom leak

    const after = await limiter.allow("k", 1100);
    expect(after.remaining).toBeCloseTo(8, 1); // ~0.1s * 10/s leak, minus 1
  });
});
