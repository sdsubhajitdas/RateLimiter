import { defineConfig } from "vitest/config";

// Separate config (not `.skip`) so the naive counter-example stays a real,
// runnable test — one that is *expected* to fail — rather than a silently
// skipped one. See tests-naive/naive.test.ts and the README.
export default defineConfig({
  test: {
    include: ["tests-naive/**/*.test.ts"],
    testTimeout: 10_000,
    hookTimeout: 10_000,
  },
});
