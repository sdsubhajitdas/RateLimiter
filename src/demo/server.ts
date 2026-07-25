import { serve } from "@hono/node-server";
import { Hono } from "hono";
import Redis from "ioredis";
import {
  FixedWindowRedis,
  LeakyBucketRedis,
  SlidingWindowCounterRedis,
  SlidingWindowLogRedis,
  TokenBucketRedis,
  type RateLimiter,
} from "../index";

const PORT = Number(process.env.PORT ?? 3000);
const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
const DEFAULT_ALGO = process.env.RATE_LIMIT_ALGO ?? "token-bucket";

// Deliberately small so the limit is easy to hit by hand with a few curls.
const LIMIT = 5;
const WINDOW_MS = 10_000;
const RATE_PER_SEC = LIMIT / (WINDOW_MS / 1000);

const redis = new Redis(REDIS_URL);

const limiters: Record<string, RateLimiter> = {
  "fixed-window": new FixedWindowRedis(redis, { limit: LIMIT, windowMs: WINDOW_MS, prefix: "demo:fw" }),
  "sliding-window-log": new SlidingWindowLogRedis(redis, {
    limit: LIMIT,
    windowMs: WINDOW_MS,
    prefix: "demo:swl",
  }),
  "sliding-window-counter": new SlidingWindowCounterRedis(redis, {
    limit: LIMIT,
    windowMs: WINDOW_MS,
    prefix: "demo:swc",
  }),
  "token-bucket": new TokenBucketRedis(redis, {
    capacity: LIMIT,
    refillPerSec: RATE_PER_SEC,
    prefix: "demo:tb",
  }),
  "leaky-bucket": new LeakyBucketRedis(redis, {
    capacity: LIMIT,
    leakPerSec: RATE_PER_SEC,
    prefix: "demo:lb",
  }),
};

const app = new Hono();

app.get("/algorithms", (c) => c.json({ available: Object.keys(limiters), default: DEFAULT_ALGO }));

app.get("/", async (c) => {
  const algo = c.req.query("algo") ?? DEFAULT_ALGO;
  const limiter = limiters[algo];
  if (!limiter) {
    return c.json({ error: `unknown algo "${algo}"`, available: Object.keys(limiters) }, 400);
  }

  // Keying on a `key` query param (instead of, say, the socket's remote
  // address) lets a single curl client simulate multiple independent
  // callers just by varying `?key=`.
  const key = c.req.query("key") ?? "anonymous";
  const result = await limiter.allow(key);

  c.header("X-RateLimit-Limit", String(limiter.limit));
  c.header("X-RateLimit-Remaining", String(result.remaining));
  c.header("X-RateLimit-Reset", String(Math.ceil(result.resetAt / 1000)));

  if (!result.allowed) {
    c.header("Retry-After", String(result.retryAfter));
    return c.json({ error: "rate limit exceeded", algo, key, retryAfter: result.retryAfter }, 429);
  }

  return c.json({ ok: true, algo, key, remaining: result.remaining });
});

serve({ fetch: app.fetch, port: PORT }, (info) => {
  console.log(`Demo server listening on http://localhost:${info.port}`);
  console.log(`Algorithms: ${Object.keys(limiters).join(", ")} (default: ${DEFAULT_ALGO})`);
  console.log(`Try: curl "http://localhost:${info.port}/?algo=token-bucket&key=alice"`);
});
