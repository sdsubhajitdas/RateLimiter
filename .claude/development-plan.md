# Development Plan: rate-limiters-from-scratch

Blog series project ("From Theory to Tested Code"): five classic rate
limiting algorithms, implemented and tested from scratch, both in-memory
and Redis-backed. Each milestone below is meant to correspond to one post
in the series.

## Milestone 1 — tooling skeleton (done)
`package.json`, strict `tsconfig.json`, dual vitest configs
(`vitest.config.ts` for the normal suite, `vitest.naive.config.ts` for the
naive counter-example so it stays a real runnable test instead of a
silently skipped one), `.gitignore`, git init.

## Milestone 2 — interfaces + in-memory algorithms + unit tests (done)
`src/limiters/types.ts` defines the shared `RateLimiter` / `RateLimitResult`
/ `Clock` contracts. Five in-memory implementations, each documented with
its trade-off:
- `fixed-window.ts` — cheap, but boundary bursts (~2x limit); see
  `tests/boundary-burst.test.ts`.
- `sliding-window-log.ts` — exact, O(n) space/time per key.
- `sliding-window-counter.ts` — O(1) approximation via weighted blend of
  current + previous window.
- `token-bucket.ts` — burst up to capacity, then steady refill rate.
- `leaky-bucket.ts` — mirror of token bucket, modeled as drain instead of
  fill.

Unit tests per algorithm in `tests/unit/*.test.ts` using `ManualClock`
(`tests/helpers/manual-clock.ts`) for deterministic time control, plus
`tests/boundary-burst.test.ts` comparing all three window-based algorithms
head-to-head on the same boundary-straddling scenario.

## Milestone 3 — Redis implementations + Lua scripts + concurrency/clock-skew tests (done)
Each algorithm gets a `*Redis` class alongside its in-memory counterpart in
the same file, backed by a Lua script in `src/limiters/redis/lua/*.lua` run
via `EVALSHA` (`src/limiters/redis/script-loader.ts`'s `LuaScript` class,
which loads lazily and reloads on `NOSCRIPT`). The atomicity is the whole
point: each script performs "read state, decide, write state" as one
uninterruptible unit, closing the race a naive multi-round-trip
implementation has (see Milestone 4).

Test coverage:
- `tests/unit/*-redis.test.ts` — one per algorithm, mirroring the
  in-memory suite's cases (burst/refill/leak, clamping, retryAfter,
  clock-skew guards) against a real Redis instance
  (`tests/helpers/redis-test-client.ts`).
- `tests/concurrency.test.ts` — fires 50 concurrent requests at a limit of
  10 for all five algorithms and asserts exactly 10 are admitted, proving
  the Lua atomicity holds under simultaneous access.

Requires a local Redis reachable at `REDIS_URL` (default
`redis://localhost:6379`) to run.

## Milestone 4 — naive counter-example (done)
`src/limiters/naive/fixed-window-naive-redis.ts`: deliberately broken fixed
window that performs the same logic as `FixedWindowRedis` but as three
separate round trips (`GET` → decide locally → `INCR`) instead of one
atomic Lua script. `tests-naive/naive.test.ts` (run via `npm run
test:naive`, its own vitest config so it's a real, expected-to-demonstrate-
the-race test rather than a skipped one) fires the same concurrent load as
`tests/concurrency.test.ts` and shows over-admission past the limit, then
runs the same load against the atomic version to show it holds. This pair
is the direct "why atomicity matters" evidence for the Milestone 3 post.

## Milestone 5 — demo app + docker-compose (pending)
`src/demo/server.ts` (referenced by the `demo` npm script, not yet
created): a small Hono HTTP server exposing an endpoint gated by one of
the rate limiters, configurable via env/query to swap algorithms. Plus a
`docker-compose.yml` so Redis is declared as part of the project instead of
a manually-run container.

## Milestone 6 — bench harness + captured RESULTS.md (pending)
`bench/run.ts` (referenced by the `bench` npm script, not yet created):
benchmarks throughput/latency of the in-memory vs. Redis-backed variants of
each algorithm. Results captured into a `RESULTS.md` for the blog post to
reference directly (`bench/results/` already exists as a scratch dir for
raw output).

## Milestone 7 — README + CI + version pins (pending)
Top-level `README.md` tying the series together (what each algorithm is,
where its tests live, how to run the naive counter-example and the demo).
GitHub Actions CI workflow running typecheck + `npm test` (+ a Redis
service container) on push/PR. Confirm dependency versions are exact-
pinned (they already are in `package.json`) and `package-lock.json` is
committed.

---

**Status tracking**: mirrored in this session's task list (Milestones 1–4
complete, 5–7 pending). Update this file when a milestone's scope changes
or a new one is added — it's the durable record; the task list is
per-session.
