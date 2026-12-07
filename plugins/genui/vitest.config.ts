import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  // vendor/ packages keep their own runner (node --test, see "test:vendor").
  test: { setupFiles: ["./test-setup.ts"], exclude: [...configDefaults.exclude, "vendor/**"] },
  resolve: {
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
});
