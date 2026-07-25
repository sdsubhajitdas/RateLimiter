import { describe, expect, it } from "bun:test";
import { TokenBucketInMemory } from "../../src/limiters/token-bucket";
import { ManualClock } from "../helpers/manual-clock";

describe("TokenBucketInMemory", () => {
  it("allows a burst up to capacity, then denies", async () => {
    const clock = new ManualClock(0);
    const limiter = new TokenBucketInMemory({ capacity: 5, refillPerSec: 1 }, clock);

    for (let i = 0; i < 5; i++) {
      expect((await limiter.allow("k")).allowed).toBe(true);
    }
    const denied = await limiter.allow("k");
    expect(denied.allowed).toBe(false);
    expect(denied.remaining).toBe(0);
  });

  it("refills at the configured rate without drifting over a long run", async () => {
    // 10 tokens/sec == 1 token per 100ms. Drain the initial burst, then
    // request at exactly the refill cadence for 1000 iterations (100s
    // simulated) — every request should be admitted with no accumulated
    // floating-point drift pushing tokens negative or unbounded.
    const clock = new ManualClock(0);
    const limiter = new TokenBucketInMemory({ capacity: 10, refillPerSec: 10 }, clock);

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

  it("clamps refill at capacity instead of accumulating unbounded tokens", async () => {
    const clock = new ManualClock(0);
    const limiter = new TokenBucketInMemory({ capacity: 10, refillPerSec: 10 }, clock);

    await limiter.allow("k"); // tokens: 10 -> 9
    clock.advance(1000 * 1000); // far more than enough to overfill if unclamped

    const result = await limiter.allow("k");
    expect(result.allowed).toBe(true);
    expect(result.remaining).toBe(9); // capacity(10) - 1, not more
  });

  it("reports retryAfter as the time needed to earn exactly one token", async () => {
    const clock = new ManualClock(0);
    const limiter = new TokenBucketInMemory({ capacity: 1, refillPerSec: 2 }, clock);

    await limiter.allow("k"); // drains the single token
    const denied = await limiter.allow("k");
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfter).toBe(1); // ceil(1 token / 2 per sec) = 1s

    clock.advance(500); // exactly enough time for 1 token at 2/sec
    const result = await limiter.allow("k");
    expect(result.allowed).toBe(true);
  });

  it("never lets an out-of-order (skewed) earlier `now` erase already-earned tokens", async () => {
    const clock = new ManualClock(0);
    const limiter = new TokenBucketInMemory({ capacity: 10, refillPerSec: 10 }, clock);

    await limiter.allow("k", 1000); // consumes 1 token, lastRefill advances to 1000

    // A second "node" with a clock running behind calls in with an earlier
    // `now`. Elapsed time against the stored lastRefill must clamp to 0,
    // not go negative and destroy tokens.
    const skewed = await limiter.allow("k", 500);
    expect(skewed.allowed).toBe(true);
    expect(skewed.remaining).toBe(8); // 9 - 1, no phantom refill or loss

    // A later, correctly-ordered call should behave as if the skewed call's
    // `now` never moved lastRefill backwards.
    const after = await limiter.allow("k", 1100);
    expect(after.remaining).toBeCloseTo(8, 1); // ~0.1s * 10/s refill, minus 1
  });
});
