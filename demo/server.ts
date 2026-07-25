import { RedisClient } from "bun";
import {
  FixedWindowRedis,
  LeakyBucketRedis,
  SlidingWindowCounterRedis,
  SlidingWindowLogRedis,
  TokenBucketRedis,
  type RateLimiter,
} from "../src/index";

const PORT = Number(process.env.PORT ?? 3000);
const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
const DEFAULT_ALGO = process.env.RATE_LIMIT_ALGO ?? "token-bucket";

// Deliberately small so the limit is easy to hit by hand with a few curls.
const LIMIT = 5;
const WINDOW_MS = 10_000;
const RATE_PER_SEC = LIMIT / (WINDOW_MS / 1000);

const redis = new RedisClient(REDIS_URL);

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

Bun.serve({
  port: PORT,
  routes: {
    "/algorithms": () => Response.json({ available: Object.keys(limiters), default: DEFAULT_ALGO }),

    "/": async (req) => {
      const url = new URL(req.url);
      const algo = url.searchParams.get("algo") ?? DEFAULT_ALGO;
      const limiter = limiters[algo];
      if (!limiter) {
        return Response.json({ error: `unknown algo "${algo}"`, available: Object.keys(limiters) }, { status: 400 });
      }

      // Keying on a `key` query param (instead of, say, the socket's remote
      // address) lets a single curl client simulate multiple independent
      // callers just by varying `?key=`.
      const key = url.searchParams.get("key") ?? "anonymous";
      const result = await limiter.allow(key);

      const headers = {
        "X-RateLimit-Limit": String(limiter.limit),
        "X-RateLimit-Remaining": String(result.remaining),
        "X-RateLimit-Reset": String(Math.ceil(result.resetAt / 1000)),
      };

      if (!result.allowed) {
        return Response.json(
          { error: "rate limit exceeded", algo, key, retryAfter: result.retryAfter },
          { status: 429, headers: { ...headers, "Retry-After": String(result.retryAfter) } },
        );
      }

      return Response.json({ ok: true, algo, key, remaining: result.remaining }, { headers });
    },
  },
});

console.log(`Demo server listening on http://localhost:${PORT}`);
console.log(`Algorithms: ${Object.keys(limiters).join(", ")} (default: ${DEFAULT_ALGO})`);
for(let algo of Object.keys(limiters)) {
  console.log(`Try: curl "http://localhost:${PORT}/?algo=${algo}&key=alice"`);
}
