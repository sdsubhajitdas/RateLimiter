import { describe, expect, it } from "bun:test";
import { FixedWindowInMemory } from "../src/limiters/fixed-window";
import { SlidingWindowLogInMemory } from "../src/limiters/sliding-window-log";
import { SlidingWindowCounterInMemory } from "../src/limiters/sliding-window-counter";
import { ManualClock } from "./helpers/manual-clock";

// Same scenario against all three window-based algorithms: 10 requests at
// t=999ms, then 10 more at t=1001ms — 2ms of real elapsed time, straddling
// the 1000ms window boundary. A fixed window resets its counter exactly at
// t=1000, so it has no memory of the first batch and admits the second
// batch in full: 20 requests allowed out of 20 in a 2ms span, for a
// nominal limit of 10. A true sliding window has no such reset and blocks
// the second batch almost entirely.
const LIMIT = 10;
const WINDOW_MS = 1000;

async function fireTwoBatchesAcrossBoundary(
  limiter: { allow(key: string): Promise<{ allowed: boolean }> },
  clock: ManualClock,
): Promise<number> {
  clock.set(999);
  let allowed = 0;
  for (let i = 0; i < LIMIT; i++) {
    if ((await limiter.allow("client")).allowed) allowed++;
  }

  clock.set(1001);
  for (let i = 0; i < LIMIT; i++) {
    if ((await limiter.allow("client")).allowed) allowed++;
  }

  return allowed;
}

describe("boundary burst", () => {
  it("fixed window admits ~2x the limit across a window boundary", async () => {
    const clock = new ManualClock(0);
    const limiter = new FixedWindowInMemory({ limit: LIMIT, windowMs: WINDOW_MS }, clock);

    const allowed = await fireTwoBatchesAcrossBoundary(limiter, clock);
    expect(allowed).toBe(20);
  });

  it("sliding window log does not admit anywhere near 2x the limit", async () => {
    const clock = new ManualClock(0);
    const limiter = new SlidingWindowLogInMemory({ limit: LIMIT, windowMs: WINDOW_MS }, clock);

    const allowed = await fireTwoBatchesAcrossBoundary(limiter, clock);
    // The first batch's entries are still within the trailing 1000ms at
    // t=1001, so the entire second batch is blocked.
    expect(allowed).toBe(10);
  });

  it("sliding window counter does not admit anywhere near 2x the limit", async () => {
    const clock = new ManualClock(0);
    const limiter = new SlidingWindowCounterInMemory({ limit: LIMIT, windowMs: WINDOW_MS }, clock);

    const allowed = await fireTwoBatchesAcrossBoundary(limiter, clock);
    // The weighted estimate lets exactly one extra request through at the
    // boundary (previousCount's weight has decayed to ~0.999 after 1ms),
    // then blocks the rest of the second batch.
    expect(allowed).toBe(11);
    expect(allowed).toBeLessThan(15); // nowhere near the fixed window's 20
  });
});
