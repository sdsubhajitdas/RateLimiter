# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A blog-companion repo ("From Theory to Tested Code"): five classic rate
limiting algorithms, each implemented twice (in-memory and Redis-backed)
and tested from scratch. Runs on [Bun](https://bun.sh) with zero runtime
dependencies — Bun's built-in test runner, Redis client, and TS execution
are used directly; there is no separate build step or web framework.

## Commands

```
bun install
docker compose up -d          # starts Redis on localhost:6379 (required for most tests)
bun run typecheck             # tsc --noEmit
bun test tests/               # or: bun run test — main suite (in-memory + Redis + boundary/concurrency)
bun run test:watch            # main suite, watch mode
bun run test:naive            # tests-naive/ — separate invocation, see below
bun run demo                  # demo HTTP server
bun run dev                   # demo server with --hot
bun run bench                 # benchmark harness
```

Run a single test file: `bun test tests/unit/token-bucket.test.ts`.
Run a single test by name: `bun test tests/unit/token-bucket.test.ts -t "refills"`.

`tests-naive/` is intentionally a separate `bun test` invocation scoped to
its own directory rather than `.skip`-ed inside the main suite — it's a
real test meant to demonstrate a race, not a disabled one. Don't fold it
into `tests/`.

Redis connection defaults to `redis://localhost:6379`; override via
`REDIS_URL` (see `.env.example`). CI (`.github/workflows/ci.yml`) runs
typecheck, `bun run test`, and `bun run test:naive` against a Redis
service container on push/PR to `master`.

## Architecture

**Shared contract** (`src/limiters/types.ts`): every limiter, in-memory or
Redis, implements `RateLimiter.allow(key, now?) → Promise<RateLimitResult>`
where `RateLimitResult` is `{ allowed, remaining, retryAfter, resetAt }`.
The optional `now` override lets callers simulate clock skew between nodes
sharing the same backing store rather than trusting the injected `Clock`.

**One file per algorithm, two classes each** (`src/limiters/<name>.ts`):
an `*InMemory` class (state in a `Map<string, ...>`) and a `*Redis` class,
sharing the same config shape and admission math so their behavior stays
provably identical. When changing one class's logic (e.g. the clock-skew
clamp in `token-bucket.ts`), check whether the sibling class needs the
same change — the in-memory and Lua implementations are meant to be
parallel, not just interface-compatible.

Algorithms and their core trade-off (see README.md for the full table):
- `fixed-window.ts` — cheap, but boundary bursts ~2x limit
- `sliding-window-log.ts` — exact, O(n) space/time per key
- `sliding-window-counter.ts` — O(1) approximation blending current +
  previous window by elapsed fraction
- `token-bucket.ts` — fills to `capacity`, refills at a steady rate
- `leaky-bucket.ts` — same admission behavior as token bucket, modeled as
  drain-down instead of fill-up

**Redis atomicity** (`src/limiters/redis/`): each `*Redis` class runs a
Lua script (`redis/lua/<name>.lua`) via `EVALSHA`, loaded lazily and
reloaded on `NOSCRIPT` by the `LuaScript` class in
`redis/script-loader.ts`. The script performs "read state, decide, write
state" as one uninterruptible unit — this is the entire point of using
Lua here, not an implementation detail. When touching a Redis limiter's
admission logic, the corresponding `.lua` file is the source of truth for
what actually runs atomically; the TypeScript class just marshals
arguments/results around `script.run()`.

**The naive counter-example** (`src/limiters/naive/fixed-window-naive-redis.ts`):
deliberately reimplements the fixed window as three separate round trips
(`GET` → decide locally → `INCR`) instead of one atomic script, to
demonstrate over-admission under concurrent load. `tests-naive/naive.test.ts`
fires 50 concurrent requests at a limit of 10 against both the naive and
atomic versions — the naive one over-admits, the atomic one holds at
exactly 10. Do not "fix" the naive implementation; being broken is its
purpose. `tests/concurrency.test.ts` runs the same concurrent-load proof
against all five real (atomic) algorithms.

**Determinism in tests**: unit tests use `ManualClock`
(`tests/helpers/manual-clock.ts`) to control time explicitly rather than
relying on real elapsed time. Redis tests use `createTestRedis()` /
`uniqueKey()` from `tests/helpers/redis-test-client.ts` — each test gets a
UUID-suffixed key so parallel tests don't collide on shared Redis state.

**Demo server** (`demo/server.ts`): a dependency-free `Bun.serve` HTTP
server exposing every Redis-backed limiter behind one endpoint, selected
via `?algo=` (default `token-bucket`, or `RATE_LIMIT_ALGO` env var) and
keyed via `?key=` to simulate multiple independent callers from one
client. Emits `X-RateLimit-*` / `Retry-After` headers and `429` on denial;
`GET /algorithms` lists what's available.

**Benchmarks** (`bench/run.ts`): times sequential `allow()` calls per
algorithm, in-memory vs Redis, with the limit set far above the iteration
count so every call takes the admitted path. `bench/RESULTS.md` is the
durable captured-run snapshot (committed); `bench/results/latest.csv` is
raw output and gitignored.

## Conventions

- `tsconfig.json` is strict (`strict`, `noUncheckedIndexedAccess`,
  `noImplicitOverride`, `exactOptionalPropertyTypes`) — respect these
  rather than loosening them for convenience.
- Lua files are imported directly as text (`... with { type: "text" }`,
  see `types/lua.d.ts`) — no separate script-loading/build step.
- Public surface is re-exported from `src/index.ts`; add new exports there
  when introducing a new limiter or type.
