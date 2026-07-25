import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Redis } from "ioredis";

const luaDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "lua");

/**
 * Loads a .lua file once and runs it via EVALSHA, which sends only the
 * script's hash instead of its full body on every call while Redis still
 * executes it atomically (single-threaded, start to finish, no other
 * command interleaves). The script is loaded into Redis's script cache
 * lazily on first use and reloaded automatically if the cache was flushed
 * (a NOSCRIPT reply) — e.g. after a Redis restart.
 */
export class LuaScript {
  private readonly source: string;
  private readonly sha: string;
  private loaded = false;

  constructor(fileName: string) {
    this.source = readFileSync(path.join(luaDir, fileName), "utf8");
    this.sha = createHash("sha1").update(this.source).digest("hex");
  }

  async run(redis: Redis, keys: string[], args: Array<string | number>): Promise<unknown> {
    if (!this.loaded) {
      await redis.script("LOAD", this.source);
      this.loaded = true;
    }

    try {
      return await redis.evalsha(this.sha, keys.length, ...keys, ...args);
    } catch (err) {
      if (err instanceof Error && err.message.includes("NOSCRIPT")) {
        this.loaded = false;
        return this.run(redis, keys, args);
      }
      throw err;
    }
  }
}
