// Browser check of the Waiting-for-you zone without BB: bundles
// scripts/zone-harness (the real zone components over stubbed SDK hooks and an
// in-memory zone server), serves it on 127.0.0.1 and screenshots it with
// playwright-core in headless chromium.
//
//   npm run build            # compiles the utilities into dist/app.css
//   node scripts/zone-shot.mjs [--out dir] [--opts dir] [--only state[,state]] [--widths 960,1280,1600]
//
// The tab states (state "tab…") are the scenario of the reference mock design/treadchat-zone/tab.html;
// at width 960 they are shot 960×620 at 2x, and the dark one is also written as zone-tab-build.jpg.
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
const widths = opt("--widths", "960,1280,1600").split(",").map(Number);
const optsDir = opt("--opts", null);
mkdirSync(out, { recursive: true });
if (optsDir !== null) mkdirSync(optsDir, { recursive: true });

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
    await page.getByRole("button", { name: "Publish the release", exact: true }).click();
    await page.getByRole("checkbox", { name: "Commit", exact: true }).click();
    await page.getByRole("checkbox", { name: "Push" }).click();
    await page.getByRole("button", { name: /^How careful/ }).click();
    await page.getByRole("radio", { name: "Staged over a day" }).click();
    await page.getByTestId("composer-draft").getByText("Steps: Commit, Push").waitFor();
  },
  // The owner sends the draft: the staged answer is answered.
  sent: async (page) => {
    await page.getByRole("button", { name: /^How careful/ }).click();
    await page.getByRole("radio", { name: "Staged over a day" }).click();
    await page.getByTestId("composer-draft").getByText("Rollout: Staged over a day").waitFor();
    await page.evaluate(() => window.__zone.send());
    await page.getByRole("group", { name: "Отвечено" }).waitFor();
  },
  // The agent withdraws a question the owner already answered: its lines leave the draft and a note says so.
  withdrawn: async (page) => {
    await page.getByRole("button", { name: /^How careful/ }).click();
    await page.getByRole("radio", { name: "Staged over a day" }).click();
    await page.getByTestId("composer-draft").getByText("Rollout: Staged over a day").waitFor();
    await page.evaluate(() => window.__zone.withdraw(1, "mode"));
    await page.getByText("Агент отозвал этот вопрос").waitFor();
  },
  // The reference scenario: the first question answered in place (two steps and "Сейчас").
  tab: async (page) => {
    await page.getByRole("checkbox", { name: "Закоммитить" }).click();
    await page.getByRole("checkbox", { name: "Запушить в main" }).click();
    await page.getByRole("radio", { name: "Сейчас" }).click();
    await page.getByTestId("composer-draft").getByText("Что сделать: Закоммитить, Запушить в main").waitFor();
  },
  // Removing the question: the next row is selected and "Убрано · Вернуть" is on screen.
  "tab-removed": async (page) => {
    await page.getByRole("button", { name: "Убрать вопрос" }).click();
    await page.getByText("Убрано").waitFor();
    await page.waitForTimeout(600);
  },
  // Folded: nothing above the composer, and the button in the action row.
  "tab-folded": async (page) => {
    await page.getByRole("button", { name: "Сообщение" }).click();
    await page.getByRole("button", { name: /^Ждут ответа: \d+$/ }).waitFor();
    // Folded, nothing sits above the composer, and the zone's button overlaps none of BB's own and is the size of its icon buttons.
    await page.waitForFunction(() => document.querySelector("[data-testid=composer-card] section") === null);
    const crowded = await page.evaluate(() => {
      const box = (element) => element.getBoundingClientRect();
      const mine = box(document.querySelector('[data-testid=action-row] button[aria-label^="Ждут ответа"]'));
      const above = box(document.querySelector("[data-testid=composer-card]")).top - box(document.querySelector("[data-testid=composer-card]").parentElement).top;
      const overlaps = [...document.querySelectorAll("[data-host-button]")].filter((other) => {
        const o = box(other);
        return o.left < mine.right && mine.left < o.right && o.top < mine.bottom && mine.top < o.bottom;
      });
      return { overlaps: overlaps.length, size: `${Math.round(mine.width)}x${Math.round(mine.height)}`, hosts: [...document.querySelectorAll("[data-host-button]")].map((h) => `${Math.round(box(h).width)}x${Math.round(box(h).height)}`), root: getComputedStyle(document.documentElement).fontSize, above };
    });
    // BB's action row clips what leaves its box (the harness row has overflow hidden): the count badge must sit inside the button.
    const badge = await page.evaluate(() => {
      const button = document.querySelector('[data-testid=action-row] button[aria-label^="Ждут ответа"]');
      const b = button.getBoundingClientRect();
      const n = button.querySelector("[data-count-badge]").getBoundingClientRect();
      const i = button.querySelector("svg").getBoundingClientRect();
      const overlapW = Math.max(0, Math.min(n.right, i.right) - Math.max(n.left, i.left));
      const overlapH = Math.max(0, Math.min(n.bottom, i.bottom) - Math.max(n.top, i.top));
      const r = (x) => [x.left, x.top, x.width, x.height].map((v) => Math.round(v * 10) / 10).join(","); return { rects: [r(b), r(n), r(i)], inside: n.left >= b.left && n.right <= b.right && n.top >= b.top && n.bottom <= b.bottom, iconCovered: (overlapW * overlapH) / (i.width * i.height), size: `${Math.round(n.width)}x${Math.round(n.height)}` };
    });
    console.log("badge", JSON.stringify(badge));
    if (optsDir !== null) {
      const row = await page.locator("[data-testid=action-row]").boundingBox();
      await page.screenshot({ path: path.join(optsDir, `badge-${opt("--badge", "after")}.jpg`), type: "jpeg", quality: 92, clip: { x: row.x + row.width - 140, y: row.y - 6, width: 140, height: row.height + 12 } });
    }
    if (!badge.inside || badge.iconCovered > 0.25) throw new Error(`badge: ${JSON.stringify(badge)}`);
    if (crowded.overlaps > 0 || crowded.size !== crowded.hosts[0]) throw new Error(`folded button: ${JSON.stringify(crowded)}`);
  },
  // Another row: a task has no fields, so the item opens in the side panel on request.
  "tab-task": async (page) => {
    await page.getByRole("button", { name: /^Ревью: 4 замечания/ }).click();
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
  // No composer: the panel's feed has no forms, so there is nothing to stage and nothing to say about the thread.
  nocomposer: async (page) => {
    await page.getByRole("heading", { name: "Ждут ответа" }).waitFor();
    if ((await page.getByRole("checkbox").count()) > 0) throw new Error("the feed holds an answer form");
  },
  // One place for a question: the blocking one ("Release gate") is only in BB's card, so the zone has no row for it,
  // while the panel's feed lists the unanswered ones and labels it. A click on an ordinary question opens it in the zone.
  feed: async (page) => {
    await page.getByRole("heading", { name: "Ждут ответа" }).waitFor();
    await page.getByText("ответ в карточке в чате").waitFor();
    const zoneHasGate = await page.locator("[data-testid=composer-card] section").getByText("Open the release gate?").count();
    if (zoneHasGate > 0) throw new Error("the zone draws the blocking question");
    if ((await page.locator("[data-testid=panel]").getByRole("checkbox").count()) > 0) throw new Error("the feed holds an answer form");
  },
};

const browser = await chromium.launch({ executablePath: chromiumPath(), headless: true });
const results = [];
try {
  for (const theme of ["light", "dark"]) {
    for (const width of widths) {
      for (const [state, act] of Object.entries(STATES)) {
        if (only !== undefined && !only.some((name) => state === name || state.startsWith(`${name}-`))) continue;
        // The reference mock is 960×620 at 2x; the other widths are plain desktop windows.
        const reference = state.startsWith("tab") && width === 960;
        const page = await browser.newPage({ viewport: { width, height: reference ? 620 : 900 }, deviceScaleFactor: reference ? 2 : 1 });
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
        // The owner's review copies of the folded and the open card: <opts>/folded-build-<folded|open>-<width>-<theme>.jpg.
        if (optsDir !== null && (state === "tab-folded" || state === "tab")) {
          await page.screenshot({ path: path.join(optsDir, `folded-build-${state === "tab" ? "open" : "folded"}-${width}-${theme}.jpg`), type: "jpeg", quality: 92 });
        }
        if (state === "tab" && reference && theme === "dark") await page.screenshot({ path: path.join(out, "zone-tab-build.jpg"), type: "jpeg", quality: 92 });
        // The spacing the reference asks for: 6 px between options, 18 px between fields, 7×10 px inside an option row.
        if (state === "tab") {
          const spacing = await page.evaluate(() => {
            const field = (id) => document.querySelector(`[data-field="${id}"]`) ?? (() => { throw new Error(`spacing: no field ${id}; the tab state must open on the release question`); })();
            const boxes = [...field("steps").querySelectorAll('[role="checkbox"]')].map((box) => box.getBoundingClientRect());
            const style = getComputedStyle(field("steps").querySelector('[role="checkbox"]'));
            return {
              optionGap: Math.round(boxes[1].top - boxes[0].bottom),
              fieldGap: Math.round(field("when").getBoundingClientRect().top - field("steps").getBoundingClientRect().bottom),
              padding: `${parseFloat(style.paddingTop)}x${parseFloat(style.paddingLeft)}`,
            };
          });
          if (spacing.optionGap !== 6 || spacing.fieldGap !== 18 || spacing.padding !== "7x10") errors.push(`spacing: ${JSON.stringify(spacing)}`);
          console.log("spacing", JSON.stringify(spacing));
        }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
        // (16 px of slack: option lists use -mx-1.5 and the review strip -mx-4 on purpose.) An element inside the banner or the panel wider than its box, other than one that scrolls or ends in an ellipsis on purpose.
        const clipped = await page.evaluate(() =>
          [...document.querySelectorAll("[data-testid=composer-card] *, [data-testid=panel] *")]
            .filter((element) => {
              const style = getComputedStyle(element);
              if (element.scrollWidth <= element.clientWidth + 16 || element.clientWidth === 0 || element.classList.contains("sr-only")) return false;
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
