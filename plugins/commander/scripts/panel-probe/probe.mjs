// S31 (task 13): the panel on 100 000 entries, production bundle, headless Chromium, three runs with the load average before each.
//   node scripts/panel-probe/probe.mjs            (from plugins/commander; PLAYWRIGHT_CORE and CHROME as in scripts/profiles-shots.mjs)
// Method: `vite build` of the same sources (minified, NODE_ENV=production) with the BB SDK replaced by a stub (sdk-shim.tsx); the real
// Commander server (backend.mjs) answers /rpc over the host filesystem worker, on a directory of 100 000 files made here (the left pane;
// the right pane opens an empty home directory, so one pane loads 100 000 entries, as in the S18/S19a harness).
// "first row" = the first file row on screen after two animation frames; "all loaded" = the summary no longer says "Загружено N записей…"
// and counts 100000 entries; both from the start of navigation. Prints one JSON line per run.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { loadavg, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
const plugin = resolve(here, "../..");
const home = process.env.HOME;
const core = process.env.PLAYWRIGHT_CORE ?? "/Users/avm/projects/Personal/domsubme/node_modules/playwright-core";
const shell = readdirSync(join(home, "Library/Caches/ms-playwright")).filter((name) => name.startsWith("chromium_headless_shell")).sort().at(-1);
const executable = process.env.CHROME ?? join(home, "Library/Caches/ms-playwright", shell, "chrome-headless-shell-mac-arm64/chrome-headless-shell");
const playwright = await import(pathToFileURL(join(core, "index.js")).href);
const { chromium } = playwright.default ?? playwright;
const runs = Number(process.env.PROBE_RUNS ?? 3);

const work = mkdtempSync(join(realpathSync(tmpdir()), "commander-panel-probe-"));
const entries = join(work, "many");
const empty = join(work, "empty");
const dist = join(work, "dist");
try {
  mkdirSync(entries);
  mkdirSync(empty);
  const body = Buffer.alloc(1024, 7);
  const made = Date.now();
  for (let first = 0; first < 100_000; first += 64) {
    await Promise.all(Array.from({ length: Math.min(64, 100_000 - first) }, (_, offset) => import("node:fs/promises").then(({ writeFile }) => writeFile(join(entries, `item-${String(first + offset).padStart(6, "0")}.bin`), body))));
  }
  console.log(JSON.stringify({ entriesMadeMs: Date.now() - made }));

  const started = Date.now();
  await build({
    root: here, configFile: false, logLevel: "error", esbuild: { jsx: "automatic" },
    resolve: { alias: { "@commander": plugin, "@": plugin, "@get-bb/plugin-sdk/app": join(here, "sdk-shim.tsx"), react: join(plugin, "node_modules/react"), "react-dom": join(plugin, "node_modules/react-dom") } },
    define: { "process.env.NODE_ENV": '"production"' },
    build: { outDir: dist, emptyOutDir: true, minify: true, sourcemap: false },
  });
  const files = readdirSync(join(dist, "assets"));
  console.log(JSON.stringify({ productionBuildMs: Date.now() - started, bundle: files }));

  const browser = await chromium.launch({ executablePath: executable, headless: true, args: ["--no-sandbox"] });
  try {
    console.log(JSON.stringify({ chromium: browser.version() }));
    for (let run = 1; run <= runs; run++) {
      const backend = spawn(process.execPath, ["--experimental-transform-types", join(here, "backend.mjs"), dist, entries, empty], { stdio: ["ignore", "pipe", "inherit"] });
      const lines = createInterface({ input: backend.stdout });
      const exited = once(backend, "exit");
      const [port] = await once(lines, "line");
      const load = loadavg().map((value) => Math.round(value * 100) / 100);
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      try {
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.addInitScript((dir) => {
          window.__fixturePath = dir;
          const frames = (name) => { if (!window.__queued) window.__queued = {}; if (window.__queued[name]) return; window.__queued[name] = true; requestAnimationFrame(() => requestAnimationFrame(() => performance.mark(name))); };
          new MutationObserver(() => {
            const text = document.body?.textContent ?? "";
            if (!performance.getEntriesByName("first-row").length && /item-\d{6}\.bin/.test(text)) frames("first-row");
            const summary = document.querySelector(".cm-summary")?.textContent ?? "";
            if (!performance.getEntriesByName("all-loaded").length && summary.includes("100000") && !summary.includes("Загружено")) frames("all-loaded");
          }).observe(document, { childList: true, subtree: true, characterData: true });
        }, entries);
        await page.goto(`http://127.0.0.1:${port}/`);
        await page.waitForFunction(() => performance.getEntriesByName("first-row").length > 0, {}, { timeout: 120_000 });
        await page.waitForFunction(() => performance.getEntriesByName("all-loaded").length > 0, {}, { timeout: 300_000 });
        const marks = await page.evaluate(() => ({ firstRowMs: Math.round(performance.getEntriesByName("first-row")[0].startTime), allLoadedMs: Math.round(performance.getEntriesByName("all-loaded")[0].startTime) }));
        const status = await (await fetch(`http://127.0.0.1:${port}/harness-status`)).json();
        const result = { run, loadAverageBefore: load, ...marks, rows: status.rows, dirListRequests: status.dirListStarted, pageErrors: errors, criterionFirstRowUnder1s: marks.firstRowMs <= 1000 };
        console.log(JSON.stringify(result));
        if (process.env.PROBE_LOG) writeFileSync(process.env.PROBE_LOG, JSON.stringify(result) + "\n", { flag: "a" });
      } finally { await page.close(); backend.kill("SIGTERM"); await exited; }
    }
  } finally { await browser.close(); }
} finally { rmSync(work, { recursive: true, force: true }); }
