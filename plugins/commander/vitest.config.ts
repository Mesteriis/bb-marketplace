// Resolves the `@/` alias (tsconfig paths, which `bb plugin build` also reads)
// so tests can render components that import the vendored design system.
import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

const pluginRoot = fileURLToPath(new URL("./", import.meta.url));

// Files whose tests are CPU-heavy: 100 001-entry plans, 1 MiB view replies, the full app in jsdom.
// Each such test costs at most about 0.6–0.7 s of CPU alone (measured 2026-11-28), but with eight
// agent threads on the machine (load average 40–80) wall time grew 5–10× past the 5 s default.
// They run one file at a time with a 30 s limit: ×50 headroom over their CPU cost. A project is
// per file, so the light tests in these files share the limit; every other file keeps 5 s.
const heavy = [
  "src/core/planner.test.ts",
  "src/core/preview.test.ts",
  "tests/file-read.test.ts",
  "app.test.tsx",
  // The whole shared suite on LocalProvider runs through the host harness, one RPC per call.
  "src/adapters/bb/provider-conformance.test.ts",
  // The shared suite through S3 requests to the in-memory server.
  "src/adapters/bb/s3-provider.conformance.test.ts",
  // The full paging case of the suite (1005 directories one by one) on LocalProvider, S3 and FTP: 0.14–1.4 s of CPU
  // alone each (measured 2026-11-29); the ordinary suite pages with a small limit.
  "src/adapters/bb/provider-listing-full.test.ts",
  "src/adapters/bb/s3-provider-runner.test.ts",
  // The same 1005 directories through WebDAV requests (MKCOL each, then a PROPFIND of the whole listing).
  "src/adapters/bb/webdav-provider.conformance.test.ts",
  // The archive flow renders the whole App in jsdom as well: about 0.2 s alone, but under the same
  // load its findBy waits (1 s each) ran out. Running it one file at a time removes that contention.
  "app-archive.test.tsx",
];

// The publish/recovery case starts three Node processes. On 2026-11-30 each used
// about 0.62 s of CPU before reporting its phase. The 5 s limit gives about 2.7×
// that combined CPU budget, but concurrent unit files exhausted it before the
// IPC gates let startup overlap. Keep this file in its own group with the 5 s limit.
const processTests = "src/adapters/bb/extension-store-process.test.ts";

// research/upstream holds donor sources (git-ignored); their tests are not ours.
const exclude = [...configDefaults.exclude, "research/**"];

// Stage 2b: provider checks against a real Docker stand run only with COMMANDER_STAND=<proto> (s3, webdav, smb, ftp,
// sftp); an ordinary `npm run check` never starts a container. Files: tests/stands/<proto>/*.stand.test.ts.
const stand = process.env.COMMANDER_STAND;

export default defineConfig({
  resolve: {
    alias: [{ find: /^@\//, replacement: pluginRoot }],
  },
  test: {
    projects: [
      {
        extends: true,
        test: { name: "unit", exclude: [...exclude, ...heavy, processTests, "tests/stands/**"] },
      },
      {
        extends: true,
        test: { name: "heavy", include: heavy, exclude, testTimeout: 30_000, fileParallelism: false },
      },
      {
        extends: true,
        test: { name: "process", include: [processTests], exclude, testTimeout: 5_000, fileParallelism: false },
      },
      ...(stand ? [{
        extends: true as const,
        test: {
          name: "stand",
          include: [`tests/stands/${stand}/**/*.stand.test.ts`],
          exclude,
          testTimeout: 120_000,
          fileParallelism: false,
        },
      }] : []),
    ],
  },
});
