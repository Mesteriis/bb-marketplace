import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));

// Bundles the harness page. The plugin's SDK import is replaced by stubs;
// the plugin's compiled utilities (dist/app.css, from `npm run build`) are
// linked by the shot script.
export default defineConfig({
  root: here("."),
  esbuild: { jsx: "automatic" },
  resolve: {
    alias: [
      { find: "@get-bb/plugin-sdk/app", replacement: here("./sdk-stub.tsx") },
      { find: /^@\//, replacement: here("../../") + "/" },
    ],
  },
  build: { outDir: process.env.ZONE_HARNESS_OUT, emptyOutDir: true, minify: false },
  logLevel: "warn",
});
