# Bench Results

Captured output of `bun run bench` (`bench/run.ts`), which times `allow()`
sequentially — one call at a time on a single Redis connection, not
pipelined or concurrent — for each of the five algorithms in both their
in-memory and Redis-backed form. Every limiter is configured with a limit
far above the iteration count, so every call takes the "admitted" code
path; the comparison is about backend cost, not about which branch a given
call happens to take.

Bun's built-in Redis client auto-pipelines by default, but since the bench
loop `await`s each call before issuing the next, nothing actually batches —
the numbers below reflect one round trip per call, same as the prior
`ioredis`-based run.

## Environment

- Bun v1.3.14, macOS (Darwin arm64, Apple M1 Pro)
- Redis 7.4.9 in Docker (`docker compose up`, `redis:7-alpine`), reached
  over `localhost:6379`
- 3,000 timed iterations per algorithm/backend pair, after a 300-iteration
  warmup

## Results

| algorithm              | backend   | ops/sec   | avg latency (ms) | p99 latency (ms) |
| ---------------------- | --------- | --------- | ----------------- | ----------------- |
| fixed-window            | in-memory | 2,792,864 | 0.0003             | 0.0012             |
| fixed-window            | redis     | 4,662     | 0.2143             | 0.4287             |
| sliding-window-log      | in-memory | 79,032    | 0.0126             | 0.0436             |
| sliding-window-log      | redis     | 4,146     | 0.2410             | 0.5491             |
| sliding-window-counter  | in-memory | 2,583,888 | 0.0003             | 0.0012             |
| sliding-window-counter  | redis     | 4,566     | 0.2189             | 0.4508             |
| token-bucket            | in-memory | 3,457,384 | 0.0003             | 0.0007             |
| token-bucket            | redis     | 4,381     | 0.2282             | 0.4671             |
| leaky-bucket            | in-memory | 3,302,750 | 0.0003             | 0.0007             |
| leaky-bucket            | redis     | 4,419     | 0.2262             | 0.4712             |

## Reading these numbers

- **In-memory is ~600-800x faster than Redis for the four O(1)-state
  algorithms, ~19x for the sliding-window-log.** That gap is almost
  entirely network round-trip cost (~0.2ms to a local Redis over TCP), not
  algorithmic overhead — every Redis-backed call is one `EVALSHA` round
  trip regardless of algorithm, so all five algorithms land within noise
  of each other on the Redis side (~4,100-4,700 ops/sec here). In-memory
  has no such floor, so it instead separates by each algorithm's actual
  per-call cost.
- **`sliding-window-log` in-memory is ~35-45x slower than the other four
  in-memory algorithms** (79k vs. ~2.6M-3.5M ops/sec) because it is the
  one algorithm with genuinely O(n) per-call cost: it filters a growing
  array of timestamps on every request. The other four keep O(1) state
  per key (a count, or a token/level + timestamp pair) regardless of
  request volume. Note this in-memory number is a single run at a fixed
  iteration count — the actual exponent shows up as iteration count
  grows, not as a fixed multiplier.
- **`sliding-window-log` redis is not correspondingly slower than the other
  Redis-backed algorithms.** Its state lives in a Redis sorted set (`ZADD`
  / `ZREMRANGEBYSCORE` / `ZCARD`), which is O(log n) internally rather than
  the O(n) array scan the in-memory version does — so on the Redis side,
  the round-trip cost still dominates and it lands in the same
  ~4,100-4,700 ops/sec band as the rest.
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
bun run bench
```

Raw CSV output lands in `bench/results/latest.csv` (gitignored — this file
is the durable, captured snapshot; re-run the command above to regenerate
your own).
