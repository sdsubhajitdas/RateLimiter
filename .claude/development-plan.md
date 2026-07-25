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

## Milestone 5 — demo app + docker-compose (done)
`src/demo/server.ts`: a Hono HTTP server exposing every Redis-backed
limiter behind one endpoint, selectable via `?algo=` (or `RATE_LIMIT_ALGO`)
and keyed via `?key=` so a single curl client can simulate multiple
independent callers. Responses carry `X-RateLimit-*` / `Retry-After`
headers and a 429 once denied; `GET /algorithms` lists what's available.
`docker-compose.yml` declares Redis as part of the project instead of a
manually-run container. Manually verified end-to-end with curl (burst,
429, per-key isolation, unknown-algo 400).

## Milestone 6 — bench harness + captured RESULTS.md (done)
`bench/run.ts`: times sequential `allow()` calls for each algorithm's
in-memory and Redis-backed form, with the limit set far above the
iteration count so every call takes the admitted path. Results captured
into `RESULTS.md` from a real run (Node 22, M1 Pro, Redis 7.4 in Docker):
in-memory is ~400-2000x faster than Redis, dominated by round-trip cost
rather than algorithm choice, while sliding-window-log's O(n) in-memory
cost shows up clearly against the other four O(1) algorithms. Raw CSV
output goes to `bench/results/latest.csv` (gitignored — RESULTS.md is the
durable snapshot).

## Milestone 7 — README + CI + version pins (done)
Top-level `README.md` tying the series together: the algorithm table, why
atomicity matters (naive counter-example), getting started, demo server
usage, bench summary, project layout. `.github/workflows/ci.yml` runs
typecheck + `npm test` + `npm run test:naive` against a Redis service
container on push/PR. Dependency versions are already exact-pinned in
`package.json` and `package-lock.json` is committed (confirmed via `git
ls-files`).

---

**Status**: all seven milestones complete. This file is the durable
record of what was built and why; the session task list mirrored it
per-session but decays across sessions — treat this file as the source of
truth for project history, and `git log` for what changed and when.
