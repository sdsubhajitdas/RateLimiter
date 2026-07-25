import { describe, expect, it } from "bun:test";
import { SlidingWindowLogInMemory } from "../../src/limiters/sliding-window-log";
import { ManualClock } from "../helpers/manual-clock";

describe("SlidingWindowLogInMemory", () => {
  it("allows exactly `limit` requests within a window and denies the next", async () => {
    const clock = new ManualClock(0);
    const limiter = new SlidingWindowLogInMemory({ limit: 3, windowMs: 1000 }, clock);

    expect((await limiter.allow("k")).allowed).toBe(true);
    expect((await limiter.allow("k")).allowed).toBe(true);
    expect((await limiter.allow("k")).allowed).toBe(true);

    const denied = await limiter.allow("k");
    expect(denied.allowed).toBe(false);
    expect(denied.remaining).toBe(0);
  });

  it("admits a new request only once the oldest one ages out of the window", async () => {
    const clock = new ManualClock(0);
    const limiter = new SlidingWindowLogInMemory({ limit: 2, windowMs: 1000 }, clock);

    await limiter.allow("k"); // t=0
    clock.set(400);
    await limiter.allow("k"); // t=400
    clock.set(500);
    expect((await limiter.allow("k")).allowed).toBe(false); // both still in window

    clock.set(999); // t=0 entry still within [ -1, 999], not yet expired
    expect((await limiter.allow("k")).allowed).toBe(false);

    clock.set(1001); // t=0 entry now older than windowMs (cutoff = 1)
    const result = await limiter.allow("k");
    expect(result.allowed).toBe(true);
  });

  it("does not allow a true sliding window to double-admit across a boundary", async () => {
    // A 1000ms limit=1 window: one admitted request should block everything
    // for a full 1000ms from that request, regardless of any fixed grid.
    const clock = new ManualClock(999);
    const limiter = new SlidingWindowLogInMemory({ limit: 1, windowMs: 1000 }, clock);

    expect((await limiter.allow("k")).allowed).toBe(true); // t=999

    clock.set(1001); // 2ms later, straddling a would-be fixed-window boundary
    expect((await limiter.allow("k")).allowed).toBe(false);
  });

  it("reports retryAfter as the time until the oldest entry expires", async () => {
    const clock = new ManualClock(0);
    const limiter = new SlidingWindowLogInMemory({ limit: 1, windowMs: 1000 }, clock);

    await limiter.allow("k"); // oldest entry at t=0, expires at t=1000
    clock.set(300);
    const denied = await limiter.allow("k");

    expect(denied.allowed).toBe(false);
    expect(denied.resetAt).toBe(1000);
    expect(denied.retryAfter).toBe(Math.ceil((1000 - 300) / 1000));
  });
});
