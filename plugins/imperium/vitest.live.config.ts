import { defineConfig } from "vitest/config";

// Живые тесты на стенде. Пока их нет, прогон не считается ошибкой.
export default defineConfig({
  test: {
    testTimeout: 120_000,
    setupFiles: ["./tests/setup.ts"],
    include: ["tests/live/**/*.test.ts"],
    passWithNoTests: true,
  },
});
