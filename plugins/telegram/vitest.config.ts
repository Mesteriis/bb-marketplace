import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: { jsx: "automatic" },
  test: {
    setupFiles: ["./tests/setup.ts"],
    // One worker per core starves them: Apple Silicon mixes fast and slow cores, and the media
    // tests run ffmpeg beside the workers. A third of the cores was faster overall and halved
    // the number of tests slower than half a second.
    maxWorkers: Math.max(2, Math.floor(availableParallelism() / 3)),
  },
});
