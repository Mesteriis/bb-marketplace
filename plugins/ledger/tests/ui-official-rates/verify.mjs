// Rates history slice: «Официальные курсы» in the settings on the real plugin with the network substituted — before a
// load both sources say so; «Обновить» loads the ECB's five years of USD (the contract's currency) while the Bank of Russia
// answers 503 every time: its row says the error, the ECB's row is loaded, the button is back. At 1280 and 390, light and
// dark, without horizontal scroll and page errors. Synthetic data; only currency codes and dates go out.
import "../support/no-network.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../../server.ts";
import { isolatePluginEnv } from "../support/plugin-env.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const require = createRequire(import.meta.url);
const { build } = require(resolve(process.env.ESBUILD));
const { chromium } = require(resolve(process.env.PLAYWRIGHT_CORE));
const modules = process.env.LEDGER_TEST_MODULES.split(":");
const shots = process.env.LEDGER_SCREENSHOTS ?? tmpdir();
const bundle = await build({
  entryPoints: [resolve(here, "route.jsx")], bundle: true, jsx: "automatic", write: false, outdir: "out", platform: "browser",
  nodePaths: modules,
  alias: { react: resolve(modules[0], "react"), "react-dom": resolve(modules[0], "react-dom") },
});
const shift = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const head = "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS,OBS_CONF,OBS_PRE_BREAK,OBS_COM,TIME_FORMAT,BREAKS,COLLECTION,COMPILING_ORG";
const asked = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (target, init) => {
  const url = new URL(String(target));
  if (url.host === "www.cbr.ru") {
    asked.push(`cbr ${url.search}`);
    return new Response("", { status: 503 });
  }
  if (url.host !== "data-api.ecb.europa.eu") return realFetch(target, init);
  asked.push(`ecb ${url.search}`);
  const rows = [];
  for (let day = url.searchParams.get("startPeriod"); day <= url.searchParams.get("endPeriod"); day = shift(day, 1)) {
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (weekday !== 0 && weekday !== 6) rows.push(`EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,${day},1.1000,A,F,,,P1D,,A,`);
  }
  return new Response(rows.length ? [head, ...rows].join("\r\n") + "\r\n" : "", { status: 200, headers: { "content-type": "text/csv" } });
};

const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
const credential = "A".repeat(43);
const endEnv = isolatePluginEnv({ LEDGER_OWNER_VERIFIER_SHA256: createHash("sha256").update(credential).digest("hex") });
const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
  await plugin(bb);
  const unlocked = await harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" }, body: "{}",
  });
  const { token } = await unlocked.json();
  const call = (method, input) => harness.behavior.callRpc(method, { ...input, token });
  await call("registry.add", { kind: "business", id: "biz", name: "Учебный предприниматель", timeZone: "UTC" });
  await call("registry.add", { kind: "client", id: "devco", businessId: "biz", name: "Учебный клиент" });
  await call("registry.add", { kind: "contract", id: "devco", clientId: "devco", reference: "Учебный договор" });
  await call("registry.setSettlement", { contractId: "devco", clientId: "devco", contour: "autonomo", accountId: "biz", currency: "USD" });
  // The start asked nothing: no foreign currency and no roubles then.
  assert.deepEqual(asked, []);
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.exposeFunction("settingsRpc", (method, input) => call(method, input));
  const css = bundle.outputFiles.find(file => file.path.endsWith(".css")).text;
  const js = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
  await page.route("https://ledger-settings.test/", route => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><div id="root"></div><script>${js}</script></html>`,
  }));
  await page.goto("https://ledger-settings.test/");
  const section = page.getByRole("region", { name: "Официальные курсы" });
  const table = section.getByRole("table", { name: "Официальные курсы" });
  await table.waitFor();
  await section.getByText(/Ledger сам загружает историю официальных курсов за 5 лет и дополняет её раз в сутки/).waitFor();
  const cells = async () => table.locator("tbody tr").evaluateAll(rows => rows.map(row => [...row.querySelectorAll("td")].map(cell => cell.textContent)));
  await page.waitForFunction(() => document.querySelectorAll("table[aria-label='Официальные курсы'] tbody tr").length === 2);
  assert.deepEqual(await table.locator("thead th").allTextContents(), ["Источник", "Валюта", "Загружено", "Дней с курсом", "Последний запуск", "Осталось и ошибка"]);
  assert.deepEqual(await cells(), [["ЕЦБ", "USD", "ещё не загружено", "0", "запусков ещё не было", ""],
    ["ЦБ РФ", "EUR", "ещё не загружено", "0", "запусков ещё не было", ""]]);
  // «Диагностика»: the calls made so far by name with their times; closed until asked for.
  const diagnostics = page.getByRole("region", { name: "Диагностика" });
  const timings = diagnostics.getByRole("table", { name: "Время запросов" });
  await diagnostics.getByText(/Только имена и время/).waitFor();
  assert.equal(await timings.isVisible(), false);
  await diagnostics.locator("summary").filter({ hasText: "Время запросов" }).click();
  await timings.waitFor();
  assert.deepEqual(await timings.locator("thead th").allTextContents(), ["Запрос", "Раз", "В среднем", "Самый долгий", "Последний", "Ошибок"]);
  const timed = Object.fromEntries((await timings.locator("tbody tr").evaluateAll(rows => rows.map(row => [...row.querySelectorAll("td")].map(cell => cell.textContent))))
    .map(row => [row[0], row]));
  assert.deepEqual([timed["registry.setSettlement"][1], timed["registry.setSettlement"][5]], ["1", "—"]);
  for (const cell of timed["registry.setSettlement"].slice(2, 5)) assert.match(cell, /^\d+\u00a0мс$|^\d+,\d\u00a0с$/u);
  assert.equal(await diagnostics.getByText("Учебный договор").count(), 0);
  for (const theme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: theme });
    await page.screenshot({ path: resolve(shots, `official-rates-empty-1280-${theme}.png`), fullPage: true });
  }
  await page.emulateMedia({ colorScheme: "light" });
  await section.getByRole("button", { name: "Обновить" }).click();
  await section.getByRole("status").filter({ hasText: "Идёт обновление курсов" }).waitFor();
  // The Bank of Russia refuses three times with a pause of 5 s between: the run ends with its error.
  await section.getByRole("button", { name: "Обновить" }).waitFor({ timeout: 40_000 });
  const rows = await cells();
  assert.equal(rows[0][0], "ЕЦБ");
  assert.match(rows[0][2], /^\d{2}\.\d{2}\.20(21|22) – \d{2}\.\d{2}\.2026$/u);
  assert.ok(Number(rows[0][3]) > 1250, rows[0][3]);
  assert.match(rows[0][4], /по кнопке: получено \d+ — сегодня/u);
  assert.equal(rows[0][5], "");
  assert.deepEqual(rows[1].slice(0, 4), ["ЦБ РФ", "EUR", "ещё не загружено", "0"]);
  assert.match(rows[1][4], /по кнопке: получено 0 — сегодня ещё не загружено/u);
  assert.match(rows[1][5], /^Осталось \d+ дн\. \d{2}\.\d{2}\.\d{4}–31\.12\.\d{4}: ЦБ РФ ответил кодом 503: курсы не получены\.$/u);
  assert.equal(asked.filter(line => line.startsWith("ecb")).length, 6);
  assert.equal(asked.filter(line => line.startsWith("cbr")).length, 3);
  // A refusal inside a source is its row's error, not the button's: no error notice.
  assert.equal(await section.getByText("Курсы не обновлены").count(), 0);
  await page.addStyleTag({ content: `
    :root { --background: #f7f7f7; --card: #fff; --foreground: #202020; }
    :root.dark { --background: #101010; --card: #121212; --foreground: #ededed; }
  ` });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate(theme => {
        document.documentElement.classList.toggle("dark", theme === "dark");
        document.documentElement.style.colorScheme = theme;
      }, theme);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${width} ${theme}`);
      assert.equal(await section.evaluate(card => { const rect = card.getBoundingClientRect(); return rect.left >= 0 && rect.right <= innerWidth; }), true);
      await page.screenshot({ path: resolve(shots, `official-rates-${width}-${theme}.png`), fullPage: true });
      console.log(`PASS Chromium · ${width}px · ${theme} · официальные курсы помещаются`);
    }
  }
  assert.deepEqual(errors, []);
  console.log("PASS Chromium · состояние до загрузки, «Обновить», ошибка ЦБ РФ в своей строке, ЕЦБ загружен");
} finally {
  globalThis.fetch = realFetch;
  await browser.close();
  await harness.lifecycle.dispose();
  endEnv();
}
