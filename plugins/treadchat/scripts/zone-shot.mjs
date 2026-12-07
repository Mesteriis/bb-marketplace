// Browser check of the Waiting-for-you zone without BB: bundles
// scripts/zone-harness (the real zone components over stubbed SDK hooks and an
// in-memory zone server), serves it on 127.0.0.1 and screenshots it with
// playwright-core in headless chromium.
//
//   npm run build            # compiles the utilities into dist/app.css
//   node scripts/zone-shot.mjs [--out dir] [--only state[,state]] [--widths 1280,1600]
//
// Screenshots: <out>/zone-<state>-<width>-<theme>.png, and review-<state>-… for the Review card's states (default out:
// $BB_THREAD_STORAGE, else a temp dir). BB's real theme is not reproduced:
// scripts/zone-harness/tokens.css stands in for its variables.
import { existsSync, mkdirSync, readdirSync, readFileSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { build } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const out = opt("--out", process.env.BB_THREAD_STORAGE ?? mkdtempSync(path.join(tmpdir(), "zone-shot-")));
const only = opt("--only", null)?.split(",");
const widths = opt("--widths", "1280,1600").split(",").map(Number);
mkdirSync(out, { recursive: true });

if (!existsSync(path.join(root, "dist/app.css"))) throw new Error("run `npm run build` first: dist/app.css holds the compiled utilities");

const dist = mkdtempSync(path.join(tmpdir(), "zone-harness-"));
process.env.ZONE_HARNESS_OUT = dist;
await build({ configFile: path.join(root, "scripts/zone-harness/vite.config.mjs") });

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const server = createServer((request, response) => {
  const url = new URL(request.url, "http://x").pathname;
  const file = url === "/dist-app.css" ? path.join(root, "dist/app.css") : path.join(dist, url === "/" ? "index.html" : url);
  try {
    response.setHeader("content-type", types[path.extname(file)] ?? "application/octet-stream");
    const body = readFileSync(file);
    // The compiled utilities are linked here, not bundled, so the build never reads dist/.
    response.end(path.extname(file) === ".html" ? String(body).replace("</head>", '<link rel="stylesheet" href="/dist-app.css"></head>') : body);
  } catch {
    response.statusCode = 404;
    response.end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;

/** The newest headless chromium shell in playwright's cache (no system dialogs, no profile). */
function chromiumPath() {
  const cache = path.join(homedir(), "Library/Caches/ms-playwright");
  const dirs = existsSync(cache) ? readdirSync(cache).filter((d) => d.startsWith("chromium_headless_shell-")).sort() : [];
  const dir = dirs.at(-1);
  return dir === undefined ? undefined : path.join(cache, dir, "chrome-headless-shell-mac-arm64/chrome-headless-shell");
}

/** Each state: what to do after load. */
const STATES = {
  banner: async () => {},
  short: async (page) => {
    await page.getByRole("checkbox", { name: "Commit", exact: true }).click();
    await page.getByRole("checkbox", { name: "Push" }).click();
    await page.getByRole("radio", { name: "Staged over a day" }).click();
    await page.getByTestId("composer-draft").getByText("Steps: Commit, Push").waitFor();
  },
  // The owner sends the draft: the staged answer is answered.
  sent: async (page) => {
    await page.getByRole("radio", { name: "Staged over a day" }).click();
    await page.getByTestId("composer-draft").getByText("Rollout: Staged over a day").waitFor();
    await page.evaluate(() => window.__zone.send());
    await page.getByRole("img", { name: "Answered" }).first().waitFor();
  },
  // The agent withdraws a question the owner already answered: its lines leave the draft and a note says so.
  withdrawn: async (page) => {
    await page.getByRole("radio", { name: "Staged over a day" }).click();
    await page.getByTestId("composer-draft").getByText("Rollout: Staged over a day").waitFor();
    await page.evaluate(() => window.__zone.withdraw(1, "mode"));
    await page.getByText("The agent withdrew this question").waitFor();
  },
  many: async () => {},
  long: async () => {},
  task: async () => {},
  design: async () => {},
  blocking: async () => {},
  // The Review card under an agent reply: the owner answers with the three controls, and each sends at once.
  review: async (page) => {
    await page.getByRole("heading", { name: "header-layout.png" }).waitFor();
    await page.getByRole("img", { name: "header-layout.png" }).waitFor();
    await page.getByLabel("Your own answer").fill("Open the pull request, and put the layout screenshot in its description.");
    await page.getByLabel("What to change").fill("Keep the old header in the settings page.");
  },
  "review-sent": async (page) => {
    await page.getByRole("heading", { name: "header.tsx" }).waitFor();
    await page.getByRole("button", { name: "Approve" }).click();
    await page.getByText("Sent: Одобряю.").scrollIntoViewIfNeeded();
  },
  // No composer on screen (another window): the card cannot send, and says so.
  "review-nocomposer": async (page) => {
    await page.getByRole("heading", { name: "header.tsx" }).waitFor();
    await page.getByText("Open the thread to answer").scrollIntoViewIfNeeded();
  },
  nocomposer: async (page) => {
    await page.getByRole("checkbox", { name: "Commit", exact: true }).click();
    await page.getByText("Open the thread to answer").waitFor();
  },
};

const browser = await chromium.launch({ executablePath: chromiumPath(), headless: true });
const results = [];
try {
  for (const theme of ["light", "dark"]) {
    for (const width of widths) {
      for (const [state, act] of Object.entries(STATES)) {
        if (only !== undefined && !only.some((name) => state === name || state.startsWith(`${name}-`))) continue;
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        const errors = [];
        page.on("response", (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
        page.on("pageerror", (error) => errors.push(String(error)));
        page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
        const composer = state.endsWith("nocomposer") ? "&composer=0" : "";
        await page.goto(`${base}/#state=${state}&theme=${theme}${composer}`);
        await page.reload();
        await page.waitForSelector("[data-testid=composer-card]");
        await page.waitForTimeout(400);
        await act(page);
        await page.waitForTimeout(150);
        // The Review card's screenshots are named review-<state>-<width>-<theme>.png.
        const file = path.join(out, `${state.startsWith("review") ? state : `zone-${state}`}-${width}-${theme}.png`);
        await page.screenshot({ path: file });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
        // (16 px of slack: option lists use -mx-1.5 and the review strip -mx-4 on purpose.) An element inside the banner or the panel wider than its box, other than one that scrolls or ends in an ellipsis on purpose.
        const clipped = await page.evaluate(() =>
          [...document.querySelectorAll("[data-testid=composer-card] *, [data-testid=panel] *")]
            .filter((element) => {
              const style = getComputedStyle(element);
              if (element.scrollWidth <= element.clientWidth + 16 || element.clientWidth === 0) return false;
              return !["auto", "scroll"].includes(style.overflowX) && style.textOverflow !== "ellipsis";
            })
            .slice(0, 5)
            .map((element) => `${element.tagName.toLowerCase()}.${String(element.className).slice(0, 60)}`),
        );
        if (clipped.length > 0) errors.push(`content wider than its box: ${clipped.join(" | ")}`);
        results.push({ file, overflow, errors });
        await page.close();
      }
    }
  }
} finally {
  await browser.close();
  server.close();
}
for (const result of results) console.log(JSON.stringify(result));
if (results.some((r) => r.overflow || r.errors.length > 0)) process.exitCode = 1;
