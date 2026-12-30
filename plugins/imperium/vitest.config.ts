import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    testTimeout: 15_000,
    setupFiles: ["./tests/setup.ts"],
    globalSetup: ["./tests/support/rust-artifact-setup.ts"],
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx", "src/**/*.test.ts", "src/**/*.test.tsx"],
    exclude: ["tests/live/**", "node_modules/**"],
  },
});
