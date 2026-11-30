// Renders the connections page with the real components and takes the 1440 and 768 screenshots.
// Needs a Playwright core and a Chromium: PLAYWRIGHT_CORE (path to playwright-core) and CHROME (executable); see the defaults.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "node:http";
import { build } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = process.env.SHOTS_OUT ?? join(root, "docs/design/stage-2b/impl");
const core = process.env.PLAYWRIGHT_CORE ?? "/Users/avm/projects/Personal/domsubme/node_modules/playwright-core";
const chrome = process.env.CHROME ?? readdirSync(join(process.env.HOME, "Library/Caches/ms-playwright")).filter((name) => name.startsWith("chromium_headless_shell")).sort().at(-1);
const executable = chrome.startsWith("/") ? chrome : join(process.env.HOME, "Library/Caches/ms-playwright", chrome, "chrome-headless-shell-mac-arm64/chrome-headless-shell");
const playwright = await import(pathToFileURL(join(core, "index.js")).href);
const { chromium } = playwright.default ?? playwright;

const dist = mkdtempSync(join(tmpdir(), "commander-shots-"));
await build({
  root, configFile: false, logLevel: "error",
  resolve: { alias: [{ find: /^@get-bb\/plugin-sdk\/app$/, replacement: join(root, "scripts/profiles-harness/sdk-stub.tsx") }, { find: /^@\//, replacement: root + "/" }] },
  define: { "process.env.NODE_ENV": '"production"' },
  build: { outDir: dist, emptyOutDir: true, minify: false, cssCodeSplit: false, lib: { entry: join(root, "scripts/profiles-harness/main.tsx"), name: "Harness", formats: ["iife"], fileName: () => "h.js" } },
});
const files = readdirSync(dist);
const js = readFileSync(join(dist, "h.js"), "utf8");
const css = files.filter((name) => name.endsWith(".css")).map((name) => readFileSync(join(dist, name), "utf8")).join("\n");
// The host's theme variables (dark), as in the design tokens of docs/design/stage-2b/tweaks.css.
const theme = `:root{--canvas:oklch(19.5% 0 0);--ink:oklch(81% 0 0);--background:var(--canvas);--foreground:var(--ink);--muted-foreground:color-mix(in oklch,var(--ink) 62%,var(--canvas));
--accent:color-mix(in oklch,var(--ink) 13%,var(--canvas));--muted:color-mix(in oklch,var(--ink) 16%,var(--canvas));--border:color-mix(in oklch,var(--ink) 19.4%,var(--canvas));
--primary:oklch(82% 0 0);--primary-foreground:oklch(21.78% 0 0);--success:oklch(74% .15 155);--warning:oklch(75% .16 50);--destructive:oklch(65% .16 22);--info:oklch(72% .11 245);--radius:8px}
*{margin:0}html,body,#root{height:100%}body{background:var(--background);color:var(--foreground);font:13px/1.4 Inter,system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased}`;
const html = `<!doctype html><meta charset="utf-8"><style>${theme}</style><style>${css}</style><div id="root"></div><script>${js}</script>`;
const server = createServer((request, response) => { response.setHeader("content-type", "text/html; charset=utf-8"); response.end(html); });
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${server.address().port}/`;

const scenes = process.argv.includes("--addressless") ? {
  1440: ["form-addressless"],
  768: ["form-addressless"],
} : process.argv.includes("--extension") ? {
  1440: ["form-extension", "extension-disabled"],
  768: ["form-extension", "extension-disabled"],
} : {
  1440: ["list", "form-s3", "form-ftp", "secret", "retarget", "tls-first", "tls-changed", "probe-confirm", "probe-result", "picker", "loading", "empty", "error", "vault", "help", "remove", "capabilities"],
  768: ["list", "detail", "form-ftp", "retarget", "tls-first", "tls-changed", "probe-result", "capabilities"],
};
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: executable });
try {
  for (const [width, names] of Object.entries(scenes)) {
    for (const name of names) {
      const page = await browser.newPage({ viewport: { width: Number(width), height: 1024 }, timezoneId: "UTC" });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
      await page.goto(base + "?scene=" + name);
      await page.waitForFunction("window.__ready === true", null, { timeout: 15000 });
      await page.waitForTimeout(150);
      if (name === "form-addressless") {
        await page.getByLabel("Репозиторий").waitFor();
        for (const label of ["Сервер", "Порт", "Пользователь", "TLS"]) {
          if (await page.getByLabel(label, { exact: true }).count()) throw new Error(`Unexpected network field: ${label}`);
        }
      }
      await page.screenshot({ path: join(out, `${name}${width === "768" ? "-768" : ""}.png`) });
      const hasOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      if (hasOverflow) errors.push("Horizontal page overflow");
      if (errors.length && (process.argv.includes("--extension") || process.argv.includes("--addressless"))) throw new Error(`${name} ${width}: ${errors.join(", ")}`);
      if (errors.length) console.error(name, width, errors);
      await page.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
console.log("shots in", out);
