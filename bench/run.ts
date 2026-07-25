import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Redis from "ioredis";
import {
  FixedWindowInMemory,
  FixedWindowRedis,
  LeakyBucketInMemory,
  LeakyBucketRedis,
  SlidingWindowCounterInMemory,
  SlidingWindowCounterRedis,
  SlidingWindowLogInMemory,
  SlidingWindowLogRedis,
  TokenBucketInMemory,
  TokenBucketRedis,
  type RateLimiter,
} from "../src/index";

// Sequential (not concurrent) round trips, one Redis connection: this
// measures per-call latency and single-connection throughput, not maximum
// achievable Redis throughput under pipelining/multiple connections. The
// point is the in-memory-vs-Redis comparison, not an absolute ceiling.
const ITERATIONS = 3000;
const WARMUP = 300;

// Configured so `allow()` never denies mid-run: a huge, never-hit ceiling
// means every call takes the same "admitted" code path, keeping the
// in-memory-vs-Redis comparison about backend cost, not about which
// branch a given call happened to take.
const CEILING = 1_000_000;
const WINDOW_MS = 60_000;

interface BenchResult {
  algorithm: string;
  backend: "in-memory" | "redis";
  opsPerSec: number;
  avgLatencyMs: number;
  p99LatencyMs: number;
}

async function bench(
  algorithm: string,
  backend: "in-memory" | "redis",
  limiter: RateLimiter,
): Promise<BenchResult> {
  const warmupKey = `${algorithm}-warmup`;
  for (let i = 0; i < WARMUP; i++) {
    await limiter.allow(warmupKey);
  }

  const key = `${algorithm}-bench`;
  const latencies: number[] = [];
  const start = performance.now();
  for (let i = 0; i < ITERATIONS; i++) {
    const t0 = performance.now();
    await limiter.allow(key);
    latencies.push(performance.now() - t0);
  }
  const totalMs = performance.now() - start;

  latencies.sort((a, b) => a - b);
  const avgLatencyMs = latencies.reduce((a, b) => a + b, 0) / latencies.length;
  const p99Index = Math.floor(latencies.length * 0.99);
  const p99LatencyMs = latencies[p99Index] ?? avgLatencyMs;

  return {
    algorithm,
    backend,
    opsPerSec: Math.round((ITERATIONS / totalMs) * 1000),
    avgLatencyMs: Number(avgLatencyMs.toFixed(4)),
    p99LatencyMs: Number(p99LatencyMs.toFixed(4)),
  };
}

function printTable(results: BenchResult[]): void {
  const header = ["algorithm", "backend", "ops/sec", "avg ms", "p99 ms"];
  const rows = results.map((r) => [
    r.algorithm,
    r.backend,
    r.opsPerSec.toLocaleString(),
    r.avgLatencyMs.toFixed(4),
    r.p99LatencyMs.toFixed(4),
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i]!.length)));
  const formatRow = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i]!)).join("  ");

  console.log(formatRow(header));
  console.log(widths.map((w) => "-".repeat(w)).join("  "));
  for (const row of rows) console.log(formatRow(row));
}

function writeCsv(results: BenchResult[]): void {
  const lines = ["algorithm,backend,ops_per_sec,avg_latency_ms,p99_latency_ms"];
  for (const r of results) {
    lines.push([r.algorithm, r.backend, r.opsPerSec, r.avgLatencyMs, r.p99LatencyMs].join(","));
  }
  const outPath = fileURLToPath(new URL("./results/latest.csv", import.meta.url));
  writeFileSync(outPath, lines.join("\n") + "\n");
  console.log(`\nWrote ${outPath}`);
}

async function main(): Promise<void> {
  const redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379");

  const suites: Array<{ algorithm: string; inMemory: RateLimiter; redisBacked: RateLimiter }> = [
    {
      algorithm: "fixed-window",
      inMemory: new FixedWindowInMemory({ limit: CEILING, windowMs: WINDOW_MS }),
      redisBacked: new FixedWindowRedis(redis, { limit: CEILING, windowMs: WINDOW_MS, prefix: "bench:fw" }),
    },
    {
      algorithm: "sliding-window-log",
      inMemory: new SlidingWindowLogInMemory({ limit: CEILING, windowMs: WINDOW_MS }),
      redisBacked: new SlidingWindowLogRedis(redis, {
        limit: CEILING,
        windowMs: WINDOW_MS,
        prefix: "bench:swl",
      }),
    },
    {
      algorithm: "sliding-window-counter",
      inMemory: new SlidingWindowCounterInMemory({ limit: CEILING, windowMs: WINDOW_MS }),
      redisBacked: new SlidingWindowCounterRedis(redis, {
        limit: CEILING,
        windowMs: WINDOW_MS,
        prefix: "bench:swc",
      }),
    },
    {
      algorithm: "token-bucket",
      inMemory: new TokenBucketInMemory({ capacity: CEILING, refillPerSec: CEILING }),
      redisBacked: new TokenBucketRedis(redis, {
        capacity: CEILING,
        refillPerSec: CEILING,
        prefix: "bench:tb",
      }),
    },
    {
      algorithm: "leaky-bucket",
      inMemory: new LeakyBucketInMemory({ capacity: CEILING, leakPerSec: CEILING }),
      redisBacked: new LeakyBucketRedis(redis, {
        capacity: CEILING,
        leakPerSec: CEILING,
        prefix: "bench:lb",
      }),
    },
  ];

  const results: BenchResult[] = [];
  for (const suite of suites) {
    results.push(await bench(suite.algorithm, "in-memory", suite.inMemory));
    results.push(await bench(suite.algorithm, "redis", suite.redisBacked));
  }

  printTable(results);
  writeCsv(results);

  await redis.quit();
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
