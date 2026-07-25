import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["tests-naive/**"],
    testTimeout: 10_000,
    hookTimeout: 10_000,
  },
});
