# rate-limiters-from-scratch

Five classic rate limiting algorithms, implemented and tested from
scratch — in-memory and Redis-backed — for the blog series **"From Theory
to Tested Code."** The thesis: engineers learn these algorithms
theoretically but rarely see real, tested implementations of them, warts
and all. This repo is that: working code, a real test suite, a benchmark,
and a deliberately broken example showing exactly what atomicity buys you.

Runs on [Bun](https://bun.sh) with zero runtime dependencies — the test
runner, Redis client, TypeScript execution, and demo HTTP server are all
Bun built-ins.

## The algorithms

Each algorithm lives in `src/limiters/<name>.ts` as two classes — an
in-memory one and a Redis-backed one — sharing the same
[`RateLimiter`](src/limiters/types.ts) interface (`allow(key, now?)` →
`{ allowed, remaining, retryAfter, resetAt }`).

| Algorithm                  | File                                   | Trade-off |
| --------------------------- | --------------------------------------- | --------- |
| Fixed window                | `src/limiters/fixed-window.ts`          | Cheapest, but a client can burst up to ~2x the limit across a window boundary — see `tests/boundary-burst.test.ts`. |
| Sliding window log          | `src/limiters/sliding-window-log.ts`    | Exact, no boundary burst, but O(n) space/time per key (one entry per admitted request). |
| Sliding window counter      | `src/limiters/sliding-window-counter.ts`| O(1)-space approximation of the log: blends the current and previous window's counts by elapsed fraction. Closes almost all of the fixed window's boundary gap. |
| Token bucket                | `src/limiters/token-bucket.ts`          | Bucket fills up to `capacity`, refills at a steady rate; admits bursts up to capacity, then settles to the refill rate. |
| Leaky bucket                | `src/limiters/leaky-bucket.ts`          | Same admission behavior as token bucket, modeled as drain-down instead of fill-up — the mirror image. |

The Redis-backed classes are atomic via a Lua script run with `EVALSHA`
(`src/limiters/redis/lua/*.lua`, loaded by `src/limiters/redis/script-loader.ts`).
Each script performs "read state, decide, write state" as one
uninterruptible unit — see **the naive counter-example** below for what
breaks without that.

## Why atomicity matters: the naive counter-example

`src/limiters/naive/fixed-window-naive-redis.ts` reimplements the fixed
window as three separate round trips — `GET` the count, decide locally,
`INCR` — instead of one atomic script. `tests-naive/naive.test.ts` fires 50
concurrent requests at a limit of 10 against both versions: the naive one
over-admits (every caller reads the same pre-increment count before any of
them writes back), the atomic one holds at exactly 10.

```
bun run test:naive
```

## Getting started

```
bun install
docker compose up -d      # starts Redis on localhost:6379
bun run typecheck
bun test                  # in-memory + Redis-backed unit tests, boundary-burst, concurrency
bun run test:naive        # the naive-vs-atomic race demonstration
```

Redis connection defaults to `redis://localhost:6379`; override with the
`REDIS_URL` env var (see `.env.example`).

## Demo server

A small HTTP server (`Bun.serve`, no framework) exposes each Redis-backed
limiter behind one endpoint, selectable per-request:

```
bun run demo
curl "http://localhost:3000/?algo=token-bucket&key=alice"
```

- `?algo=` — one of `fixed-window`, `sliding-window-log`,
  `sliding-window-counter`, `token-bucket`, `leaky-bucket` (default:
  `token-bucket`, or set `RATE_LIMIT_ALGO`)
- `?key=` — lets one client simulate multiple independent callers instead
  of always hitting the same bucket
- Responses carry `X-RateLimit-Limit` / `X-RateLimit-Remaining` /
  `X-RateLimit-Reset` headers, plus `Retry-After` and a `429` once the
  limit is hit
- `GET /algorithms` lists what's available

## Benchmarks

```
bun run bench
```

Times sequential `allow()` calls for each algorithm's in-memory and
Redis-backed form. See [`bench/RESULTS.md`](bench/RESULTS.md) for a captured run and
what it means — short version: in-memory is ~400-2000x faster, dominated
by Redis's network round-trip rather than algorithm choice.

## Project layout

```
src/limiters/            in-memory + Redis classes, one file per algorithm
src/limiters/redis/      Lua scripts + the EVALSHA-based script loader
src/limiters/naive/      the deliberately-broken counter-example
demo/                    the demo HTTP server (Bun.serve)
bench/                   benchmark harness + captured results (RESULTS.md)
tests/                   in-memory unit tests, Redis unit tests, boundary-burst, concurrency
tests-naive/             the naive-vs-atomic race test (run separately, see below)
```

`tests-naive/` is a separate `bun test` invocation (`bun run test:naive`,
scoped to that directory) rather than `.skip`-ing that test file within the
main suite — it's a real, runnable, expected-to-demonstrate-the-race test,
not a silently skipped one.

## Requirements

[Bun](https://bun.sh) >=1.3, Docker (for Redis via `docker compose up -d`).
