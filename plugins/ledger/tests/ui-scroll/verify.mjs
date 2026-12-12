// A long section inside BB's own frame: BB puts the plugin into a fixed-height flex column with `overflow: hidden`
// and a `display: contents` element in between, so the section has to scroll by itself. Both layouts are checked:
// with BB's navigation column (the native stand) and with Ledger's own shell. Variables: tests/native-workspace/README.md.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { openLedger, openSection } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const require = createRequire(import.meta.url);
const nodePaths = (process.env.LEDGER_TEST_MODULES ?? process.env.UI_NODE_MODULES ?? "").split(":");
const { build } = require(resolve(process.env.ESBUILD ?? resolve(nodePaths[0], "esbuild")));
const { chromium } = require(resolve(process.env.PLAYWRIGHT_CORE ?? resolve(nodePaths[0], "playwright-core")));
const credential = "A".repeat(43);
const sizes = [{ width: 1440, height: 900 }, { width: 1280, height: 800 }, { width: 390, height: 844 }];

/** Twenty November expenses in the general ledger and two clients for the unsaved-form dialog. */
async function seed(rpc, token) {
  for (const row of [
    { kind: "business", id: "biz", name: "Учебное дело" },
    { kind: "client", id: "ca", businessId: "biz", name: "Клиент А" },
    { kind: "client", id: "cb", businessId: "biz", name: "Клиент Б" },
  ]) await rpc("registry.add", { token, ...row });
  for (let day = 1; day <= 20; day++) {
    const date = `2026-11-${String(day).padStart(2, "0")}`;
    await rpc("expense_save", { token, projectId: "_general", id: `e${day}`, supplier: `Учебный поставщик ${day}`,
      category: "other", date, minor: String(1000 + day), currency: "EUR", basis: `Учебная трата ${day}`,
      vat: { baseMinor: String(1000 + day), rate: "0", vatMinor: "0" } });
  }
}

const scroller = page => page.locator(".ledger-app").first();

/** The window stays still, the section scrolls with the wheel and its last row comes into view. */
async function scrollsToLastRow(page, label) {
  const table = page.getByRole("table", { name: "Расходы за ноябрь 2026" });
  const last = table.locator("tbody tr").filter({ hasText: "Учебный поставщик 1" }).last();
  await last.waitFor({ state: "attached" });
  const viewport = page.viewportSize();
  assert.ok((await last.boundingBox()).y > viewport.height, `${label}: последняя строка сразу видна, проверка ничего не докажет`);
  const box = await page.locator(".ledger-app").first().boundingBox();
  await page.mouse.move(box.x + box.width / 2, Math.min(box.y + box.height, viewport.height) - 40);
  const outside = async () => { const row = await last.boundingBox(); return row.y + row.height > viewport.height; };
  for (let i = 0; i < 40 && await outside(); i++) {
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(30);
  }
  const row = await last.boundingBox();
  assert.ok(row.y >= 0 && row.y + row.height <= viewport.height, `${label}: последняя строка не видна (${row.y})`);
  assert.equal(await page.evaluate(() => scrollY), 0, `${label}: прокручивается окно, а не раздел`);
  assert.ok(await scroller(page).evaluate(node => node.scrollTop > 0), `${label}: раздел не прокрутился`);
  // One scroll area: nothing inside the section scrolls on its own.
  assert.equal(await page.evaluate(() => [...document.querySelectorAll(".ledger-app *")]
    .filter(node => node.scrollTop > 0).length), 0, `${label}: двойная прокрутка`);
}

/** No date in a kit table wraps: `дд.мм.гггг` stays on one line. */
async function datesOnOneLine(page, label) {
  const wrapped = await page.evaluate(() => [...document.querySelectorAll(".ledger-data-table td")].filter(cell => {
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!/^\d{2}\.\d{2}\.\d{4}$/.test(node.textContent.trim())) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const lines = new Set([...range.getClientRects()].map(rect => Math.round(rect.top)));
      if (lines.size > 1) return true;
    }
    return false;
  }).map(cell => cell.textContent));
  assert.deepEqual(wrapped, [], `${label}: дата переносится`);
}

test("раздел в рамке BB с навигацией BB прокручивается сам, навигация и шапка BB остаются на месте", { timeout: 180_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-25T10:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(rpc, token);
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-11-25T10:00:00Z", frame: "bb" });
  await page.getByLabel("Ключ доступа").fill(credential);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  await openSection(page, "Расходы и компенсации");
  await page.getByRole("table", { name: "Расходы за ноябрь 2026" }).waitFor();
  for (const theme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    for (const size of sizes) {
      const label = `BB · ${size.width} · ${theme}`;
      await page.setViewportSize(size);
      await scroller(page).evaluate(node => { node.scrollTop = 0; });
      const header = await page.locator("#host-header").boundingBox();
      const left = size.width > 700 ? await nav.boundingBox() : null;
      await scrollsToLastRow(page, label);
      assert.deepEqual(await page.locator("#host-header").boundingBox(), header, `${label}: шапка BB уехала`);
      if (left) assert.deepEqual(await nav.boundingBox(), left, `${label}: навигация BB уехала вместе с разделом`);
      // The context bar belongs to the section: it scrolls away with the content and comes back at the top.
      await datesOnOneLine(page, label);
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  // BB's columns leave the section narrower than the window: the table squeezes, its dates must not wrap.
  await page.locator("#toggle-details").click();
  for (const width of [1280, 1100, 1024, 900, 820, 760, 701]) {
    await page.setViewportSize({ width, height: 900 });
    await datesOnOneLine(page, `BB с панелью деталей · ${width}`);
  }
  await page.locator("#toggle-details").click();
  await page.setViewportSize(sizes[0]);
  // A form opened at the bottom edge: its select and buttons are reachable, nothing is clipped.
  const lastRow = page.getByRole("table", { name: "Расходы за ноябрь 2026" }).locator("tbody tr")
    .filter({ hasText: "Учебный поставщик 1" }).last();
  await lastRow.getByRole("button", { name: "Изменить", exact: true }).click();
  const form = page.getByRole("form", { name: "Изменить расход Учебный поставщик 1" });
  await form.getByLabel("Ставка IVA", { exact: true }).selectOption("4");
  const save = form.getByRole("button", { name: "Сохранить изменения" });
  await save.scrollIntoViewIfNeeded();
  const box = await save.boundingBox();
  assert.ok(box.y + box.height <= sizes[0].height, "Кнопка формы у нижнего края обрезана");
  // A dialog opened with the section scrolled down sits in the viewport, above the frame.
  await openSection(page, "Клиенты");
  const client = page.getByRole("region", { name: "Контекст расчётов" }).getByRole("combobox", { name: "Клиент", exact: true });
  await client.selectOption("ca");
  await page.getByRole("button", { name: "Новый проект", exact: true }).click();
  await page.getByLabel("Название", { exact: true }).fill("Несохранённый проект");
  await scroller(page).evaluate(node => { node.scrollTop = node.scrollHeight; });
  await client.selectOption("cb");
  const dialog = page.getByRole("dialog", { name: "Несохранённые изменения" });
  const shown = await dialog.boundingBox();
  assert.ok(shown.y >= 0 && shown.y + shown.height <= sizes[0].height, "Диалог обрезан рамкой");
  await dialog.getByRole("button", { name: "Отмена", exact: true }).click();
  assert.deepEqual(errors, []);
});

test("раздел в рамке BB без навигации BB прокручивается сам, своя навигация Ledger остаётся на месте", { timeout: 120_000 }, async t => {
  // The stand's server lives at the browser's time (set below): its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-25T10:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(rpc, token);
  await post("/owner/revoke", token);
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("../app-shell/route.jsx", import.meta.url))],
    bundle: true, jsx: "automatic", write: false, outdir: "out", nodePaths,
    alias: { react: resolve(nodePaths[0], "react"), "react-dom": resolve(nodePaths[0], "react-dom") },
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROME });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: sizes[0] });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const origin = "https://ledger.test";
  const prefix = "/api/v1/plugins/makosh-ledger/http";
  await page.route(origin + "/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/rpc") {
      const { method, input } = request.postDataJSON();
      try {
        await route.fulfill({ json: await rpc(method, input) });
      } catch (error) {
        await route.fulfill({ status: 400, json: { code: error.code, message: error.message } });
      }
    } else if (path.startsWith(prefix + "/owner/")) {
      const response = await post(path.slice(prefix.length), request.headers().authorization.slice("Bearer ".length));
      await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
    } else {
      await route.fulfill({ contentType: "text/html", body: `<html lang="ru"><meta charset="utf-8">
        <style>html, body { height: 100%; margin: 0; overflow: hidden; } body { display: flex; flex-direction: column; }
        .bb-pane { display: flex; flex: 1 1 0%; min-height: 0; flex-direction: column; overflow: hidden; }
        #root { display: contents; }</style>
        <div class="bb-pane"><div id="root"></div></div></html>` });
    }
  });
  await page.clock.setFixedTime(new Date("2026-11-25T10:00:00Z"));
  await page.goto(origin + "/connected");
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  await page.getByLabel("Ключ доступа").fill(credential);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const nav = page.getByRole("navigation", { name: "Разделы", exact: true });
  await openSection(page, "Расходы и компенсации");
  await page.getByRole("table", { name: "Расходы за ноябрь 2026" }).waitFor();
  for (const theme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: theme });
    for (const size of sizes) {
      const label = `Ledger · ${size.width} · ${theme}`;
      await page.setViewportSize(size);
      await scroller(page).evaluate(node => { node.scrollTop = 0; });
      // Beside the section on a wide pane; on a narrow one the menu button in Ledger's header is the navigation.
      const sidebar = page.locator(size.width > 720 ? ".ledger-sidebar" : ".ledger-header");
      const before = await sidebar.boundingBox();
      await scrollsToLastRow(page, label);
      // Ledger's own navigation stays in view while the section scrolls under it: in place beside the section,
      // pinned to the top when the narrow layout puts it above the section.
      const after = await sidebar.boundingBox();
      if (size.width > 720) assert.equal(after.y, before.y, `${label}: навигация Ledger уехала`);
      else assert.ok(after.y === 0 && after.height > 0, `${label}: навигация Ledger ушла из вида (${after.y})`);
      await datesOnOneLine(page, label);
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  // BB's own title bar takes the top of the window, so the pane is lower than the window: the pinned navigation fits
  // the pane (900 − 60 = 840), not the window, and stays at the pane's top to the last row.
  await page.setViewportSize({ width: 1440, height: 900 });
  const titleBar = await page.addStyleTag({ content: ".bb-pane { margin-top: 60px; }" });
  await scroller(page).evaluate(node => { node.scrollTop = 0; });
  const paneSidebar = page.locator(".ledger-sidebar");
  // The style is applied with the next layout: measured once it is (small slice 9, item 5 — read at once, the box was
  // sometimes still 900 high). The check below stays exact; a layout that never reaches 60 / 840 still fails it.
  await page.waitForFunction(() => {
    const box = document.querySelector(".ledger-sidebar")?.getBoundingClientRect();
    return Boolean(box && box.y === 60 && box.height === 840);
  }, null, { timeout: 2000 }).catch(() => undefined);
  const paneBefore = await paneSidebar.boundingBox();
  assert.deepEqual([paneBefore.y, paneBefore.height], [60, 840], "Область ниже окна: навигация не по области");
  await scrollsToLastRow(page, "Ledger · область 840");
  const paneAfter = await paneSidebar.boundingBox();
  assert.deepEqual([paneAfter.y, paneAfter.height], [60, 840], "Область ниже окна: навигация уехала");
  await titleBar.evaluate(node => node.remove());
  // A low window: the pinned navigation is taller than the pane and scrolls by itself to its last section.
  await page.setViewportSize({ width: 1440, height: 300 });
  await scroller(page).evaluate(node => { node.scrollTop = 0; });
  const lastSection = nav.getByRole("button").last();
  const sidebar = page.locator(".ledger-sidebar");
  // The navigation fits the pane and scrolls inside itself, instead of hanging below the pane's edge.
  const navBox = await sidebar.boundingBox();
  assert.ok(navBox.y + navBox.height <= 300, `Низкое окно: навигация выше окна (${navBox.y + navBox.height})`);
  await sidebar.evaluate(node => { node.scrollTop = node.scrollHeight; });
  const reached = await lastSection.boundingBox();
  assert.ok(reached.y >= 0 && reached.y + reached.height <= 300, `Низкое окно: последний раздел навигации недостижим (${reached.y})`);
  assert.equal(await scroller(page).evaluate(node => node.scrollTop), 0, "Навигация прокручивается сама, раздел стоит");
  assert.equal(await page.evaluate(() => scrollY), 0);
  assert.deepEqual(errors, []);
});
