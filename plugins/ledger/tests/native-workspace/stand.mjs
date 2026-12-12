import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { experimental_PluginRpcCallError } from "@get-bb/plugin-sdk/app";
import { sessionRefusedMessage } from "../../src/adapters/bb/access/session-refusal.ts";
import { areas } from "../../src/ui/shell/areas.ts";
import { sectionGroups } from "../../src/ui/shell/sections.ts";

const require = createRequire(import.meta.url);
const nodePaths = (process.env.LEDGER_TEST_MODULES ?? process.env.UI_NODE_MODULES ?? "").split(":");
const { build } = require(resolve(process.env.ESBUILD ?? resolve(nodePaths[0], "esbuild")));
const { chromium } = require(resolve(process.env.PLAYWRIGHT_CORE ?? resolve(nodePaths[0], "playwright-core")));
const origin = "https://ledger.test";
export const workspacePath = "/plugins/makosh-ledger/ledger";
export const settingsPath = "/settings/plugins/makosh-ledger";
const hostMarkup = `<!doctype html>
<html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { color-scheme: light; --background: #f7f7f9; --foreground: rgb(25, 30, 35);
    --card: white; --border: #d7dadf; --sidebar: #f0f0f4; --primary: #424eb3; --primary-foreground: white; }
  :root.dark { color-scheme: dark; --background: #171922; --foreground: rgb(225, 230, 235);
    --card: #21242e; --border: #414554; --sidebar: #1c1e28; --primary: #abb6ff; --primary-foreground: #11121a; }
  body { margin: 0; font: 14px system-ui; background: var(--background); color: var(--foreground); }
  #host-header { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 10px 14px;
    background: var(--sidebar); border-bottom: 1px solid var(--border); }
  #host-grid { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: start; }
  #left:not(:empty) { width: 220px; background: var(--sidebar); border-right: 1px solid var(--border); }
  #right:not(:empty) { width: 245px; padding: 12px; border-left: 1px solid var(--border); }
  #left nav { display: grid; gap: 10px; padding: 10px; background: var(--sidebar); }
  #left nav p { margin: 4px; font-size: 12px; }
  #left nav button { display: block; width: 100%; padding: 6px; border: 0; border-radius: 6px;
    background: transparent; color: inherit; text-align: left; }
  #left nav button[aria-current="page"] { background: var(--card); font-weight: 650; }
  #right dl { margin: 0; }
  #right dd { margin: 0 0 10px; }
  #toggle-nav { display: none; }
  @media (max-width: 700px) {
    #host-grid { display: block; }
    #left:not(:empty) { display: none; }
    #left.open:not(:empty), #right:not(:empty) { display: block; width: auto; border: 0; }
    #toggle-nav:not([hidden]) { display: inline-block; }
  }
</style>
<div id="overlay" data-bb-plugin="makosh-ledger"></div>
<header id="host-header">
  <strong>BB · Ledger</strong>
  <span>Синтетический хост</span>
  <button id="toggle-nav" aria-controls="left" aria-expanded="false" hidden>Панель разделов BB</button>
  <span id="header" data-bb-plugin="makosh-ledger"></span>
  <button id="toggle-details" hidden>Детали</button>
</header>
<div id="host-grid">
  <aside id="left" data-bb-plugin="makosh-ledger"></aside>
  <div id="body" data-bb-plugin="makosh-ledger"></div>
  <aside id="right" data-bb-plugin="makosh-ledger"></aside>
</div>
</html>`;

/**
 * BB's own frame around a plugin section (as measured in BB): a fixed-height flex column with `overflow: hidden`,
 * then a `display: contents` element, then the plugin. The window itself does not scroll.
 */
const bbFrameMarkup = hostMarkup
  .replace("</style>", `  html, body { height: 100%; overflow: hidden; }
  body { display: flex; flex-direction: column; }
  #host-grid { flex: 1 1 0%; min-height: 0; align-items: stretch; grid-template-rows: minmax(0, 1fr); }
  #left:not(:empty), #right:not(:empty) { overflow-y: auto; }
  .bb-pane { display: flex; flex: 1 1 0%; min-height: 0; flex-direction: column; overflow: hidden; }
  #body { display: contents; }
  @media (max-width: 700px) {
    #host-grid { display: flex; flex-direction: column; }
    #left.open:not(:empty) { flex: none; max-height: 50%; }
  }
</style>`)
  .replace('<div id="body" data-bb-plugin="makosh-ledger"></div>',
    '<div class="bb-pane"><div id="body" data-bb-plugin="makosh-ledger"></div></div>');

const bundle = await build({
  entryPoints: [fileURLToPath(new URL("./route.jsx", import.meta.url))],
  bundle: true, jsx: "automatic", write: false, outdir: "out", nodePaths,
  alias: { react: resolve(nodePaths[0], "react"), "react-dom": resolve(nodePaths[0], "react-dom") },
});
/**
 * `control` (trusted stand): `lost = true` drops every session as a plugin restart does, `down = n` refuses the next
 * n entries. `clock: "install"` lets a test move the browser's clock forward.
 * `frame: "bb"` draws the section inside BB's own non-scrolling frame instead of an ordinary scrolling document.
 * `calls.log` keeps every protected RPC as `{ method, input }` without the session token. `fail(method, input)`
 * may return `{ code, message }` to refuse a call on the stand; `respond(method, value)` may replace an answer, or
 * hold it (a promise).
 */
export async function openLedger(t, { post, rpc, trusted = false, context = {}, time, clock, fail, respond, frame, control }, startPath = workspacePath) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME });
  t.after(() => browser.close());
  // Motion is off unless a scenario asks for it (`context: { reducedMotion: "no-preference" }`): geometry and colours
  // are read at rest.
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", ...context });
  const errors = [];
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => errors.push(error.message));
  const calls = { unlocks: 0, enters: 0, protected: 0, log: [] };
  await page.route(origin + "/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.includes("/http/owner/")) {
      const endpoint = path.slice(path.indexOf("/owner/"));
      if (endpoint === "/owner/enter" && !trusted) return route.fulfill({ status: 404 });
      if (endpoint === "/owner/enter") {
        calls.enters++;
        // A plugin restart: BB does not answer yet.
        if (control?.down > 0) {
          control.down--;
          return route.abort("connectionrefused");
        }
      }
      if (endpoint === "/owner/session" && control?.lost) return route.fulfill({ status: 403 });
      if (endpoint === "/owner/unlock") calls.unlocks++;
      if (endpoint === "/owner/enter" && control) control.lost = false;
      const response = endpoint === "/owner/enter"
        ? await post("/owner/unlock", "A".repeat(43))
        : await post(endpoint, request.headers().authorization.slice(7));
      return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
    }
    if (path === "/rpc") {
      const { method, input } = request.postDataJSON();
      calls.protected++;
      const { token: _token, ...logged } = input ?? {};
      calls.log.push({ method, input: logged });
      // Every session was dropped (a plugin restart): the server refuses the old token.
      // As owner-rpc.ts answers before the handler: the request did nothing.
      const refusal = control?.lost ? { code: "forbidden", message: sessionRefusedMessage } : fail?.(method, logged);
      if (refusal) return route.fulfill({ json: { ok: false, error: refusal } });
      try {
        const value = await rpc(method, input);
        return route.fulfill({ json: { ok: true, value: respond ? await respond(method, value) : value } });
      } catch (error) {
        if (!(error instanceof experimental_PluginRpcCallError)) throw error;
        return route.fulfill({ json: { ok: false, error: { code: error.code, message: error.message } } });
      }
    }
    return route.fulfill({ contentType: "text/html", body: frame === "bb" ? bbFrameMarkup : hostMarkup });
  });
  if (time && clock === "install") await page.clock.install({ time: new Date(time) });
  else if (time) await page.clock.setFixedTime(new Date(time));
  await page.goto(origin + startPath);
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  return { page, errors, calls };
}

const sectionIds = Object.fromEntries(sectionGroups.flatMap(group => group.items.map(item => [item.title, item.id])));

/** Opens a section by its title wherever its button lives: BB's side panel (or Ledger's own navigation where BB gives
 * none) lists the areas, the page its sub-sections. */
export async function openSection(page, title) {
  const id = sectionIds[title];
  if (!id) throw new Error(`Нет раздела «${title}»`);
  const area = areas.find(row => row.sections.includes(id));
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" })
    .or(page.getByRole("navigation", { name: "Разделы", exact: true })).first();
  // A narrow page keeps the navigation behind a toggle (BB's own, or Ledger's menu); a scenario may have opened it already.
  if (!(await nav.isVisible())) {
    for (const name of ["Панель разделов BB", "Меню разделов"]) {
      const toggle = page.getByRole("button", { name, exact: true });
      if (await toggle.isVisible()) { await toggle.click(); break; }
    }
  }
  await nav.waitFor();
  // An area already open keeps its section: its button would lead back to the area's first one.
  const areaButton = nav.getByRole("button", { name: area.title, exact: true });
  if (await areaButton.getAttribute("aria-current") !== "page") await areaButton.click();
  const sub = page.getByRole("navigation", { name: "Подразделы" }).getByRole("button", { name: title, exact: true });
  if (title !== area.title || await sub.count()) await sub.click();
}

/** Waits until the section with this title is the one shown: the page's heading names it (after its area, when the
 * two differ) and the sub-navigation marks it. */
export async function sectionShown(page, title) {
  const id = sectionIds[title];
  if (!id) throw new Error(`Нет раздела «${title}»`);
  const area = areas.find(row => row.sections.includes(id));
  await page.getByRole("heading", { level: 1, name: title === area.title ? title : `${area.title} — ${title}`, exact: true }).waitFor();
  if (title !== area.title) {
    await page.getByRole("navigation", { name: "Подразделы" }).locator('button[aria-current="page"]').filter({ hasText: title }).waitFor();
  }
}
