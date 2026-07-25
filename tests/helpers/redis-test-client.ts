import Redis from "ioredis";

export function createTestRedis(): Redis {
  const url = process.env.REDIS_URL ?? "redis://localhost:6379";
  return new Redis(url, { maxRetriesPerRequest: 1 });
}

export function uniqueKey(prefix: string): string {
  return `${prefix}:${crypto.randomUUID()}`;
}
