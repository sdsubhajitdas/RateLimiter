export interface RateLimitResult {
  allowed: boolean;
  /** Requests/tokens left after this call is accounted for. Never negative. */
  remaining: number;
  /** Seconds until a denied caller should retry. 0 when allowed. */
  retryAfter: number;
  /** Epoch ms when the window/bucket fully resets to its initial state. */
  resetAt: number;
}

export interface RateLimiter {
  readonly limit: number;
  /**
   * @param now Optional override for the current time (epoch ms). Defaults to
   * the limiter's injected Clock. Callers use this to simulate clock skew
   * between nodes sharing the same backing store.
   */
  allow(key: string, now?: number): Promise<RateLimitResult>;
}

export interface Clock {
  now(): number;
}
