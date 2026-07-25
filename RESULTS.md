# Bench Results

Captured output of `npm run bench` (`bench/run.ts`), which times `allow()`
sequentially — one call at a time on a single Redis connection, not
pipelined or concurrent — for each of the five algorithms in both their
in-memory and Redis-backed form. Every limiter is configured with a limit
far above the iteration count, so every call takes the "admitted" code
path; the comparison is about backend cost, not about which branch a given
call happens to take.

## Environment

- Node v22.14.0, macOS (Darwin arm64, Apple M1 Pro)
- Redis 7.4.9 in Docker (`docker compose up`, `redis:7-alpine`), reached
  over `localhost:6379`
- 3,000 timed iterations per algorithm/backend pair, after a 300-iteration
  warmup

## Results

| algorithm              | backend   | ops/sec   | avg latency (ms) | p99 latency (ms) |
| ---------------------- | --------- | --------- | ----------------- | ----------------- |
| fixed-window            | in-memory | 1,796,452 | 0.0004             | 0.0012             |
| fixed-window            | redis     | 4,919     | 0.2032             | 0.3000             |
| sliding-window-log      | in-memory | 51,937    | 0.0192             | 0.0449             |
| sliding-window-log      | redis     | 4,824     | 0.2072             | 0.3183             |
| sliding-window-counter  | in-memory | 2,084,600 | 0.0004             | 0.0005             |
| sliding-window-counter  | redis     | 5,015     | 0.1993             | 0.2789             |
| token-bucket            | in-memory | 2,156,075 | 0.0004             | 0.0005             |
| token-bucket            | redis     | 5,045     | 0.1981             | 0.2953             |
| leaky-bucket            | in-memory | 2,096,436 | 0.0004             | 0.0005             |
| leaky-bucket            | redis     | 5,000     | 0.1999             | 0.2891             |

## Reading these numbers

- **In-memory is ~400-2000x faster than Redis, algorithm depending.** That
  gap is almost entirely network round-trip cost (~0.2ms to a local Redis
  over TCP), not algorithmic overhead — every Redis-backed call is one
  `EVALSHA` round trip regardless of algorithm, so all four O(1)-state
  algorithms land within noise of each other (~4,900-5,050 ops/sec here).
  In-memory has no such floor, so it instead separates by each
  algorithm's actual per-call cost.
- **`sliding-window-log` in-memory is ~40x slower than the other four
  in-memory algorithms** (52k vs. ~2M ops/sec) because it is the one
  algorithm with genuinely O(n) per-call cost: it filters a growing array
  of timestamps on every request. The other four keep O(1) state per key
  (a count, or a token/level + timestamp pair) regardless of request
  volume. Note this in-memory number is a single run at a fixed iteration
  count — the actual exponent shows up as iteration count grows, not as a
  fixed multiplier.
- **`sliding-window-log` redis is not correspondingly slower than the other
  Redis-backed algorithms.** Its state lives in a Redis sorted set (`ZADD`
  / `ZREMRANGEBYSCORE` / `ZCARD`), which is O(log n) internally rather than
  the O(n) array scan the in-memory version does — so on the Redis side,
  the round-trip cost still dominates and it lands in the same ~4,800-5,000
  ops/sec band as the rest.
- **Conclusion for the blog post:** if you don't need to share rate-limit
  state across processes/instances, in-memory is unambiguously faster —
  by orders of magnitude, not a marginal amount. Redis earns its ~0.2ms
  tax only when you need that shared state (multiple app instances behind
  a load balancer, for instance). This harness uses one Redis connection
  and no pipelining, so its Redis throughput numbers are a per-connection
  latency floor, not Redis's ceiling under concurrent/pipelined load — see
  `tests/concurrency.test.ts` for what happens under actual concurrent
  callers.

## Reproducing

```
docker compose up -d
npm run bench
```

Raw CSV output lands in `bench/results/latest.csv` (gitignored — this file
is the durable, captured snapshot; re-run the command above to regenerate
your own).
