// Small slice 15 in a real browser over the plugin's own server (fake BB host, synthetic data): a USD invoice of 3 600,00
// from 31.10.2026 issued before the ECB rates are loaded — its card says it waits for the official rate; after the load the
// card shows 1,1172 USD за 1 EUR от 30.10.2026 put in by Ledger, and that the owner's own rate replaces it. 1280 and 390.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fxStand } from "../fx-income/fixture.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const shots = process.env.LEDGER_SCREENSHOTS ?? tmpdir();
const require = createRequire(import.meta.url);
const modules = resolve(process.env.UI_NODE_MODULES);
const { build } = require(resolve(modules, "esbuild"));
const { chromium } = require(resolve(modules, "playwright-core"));
const bundle = await build({
  entryPoints: [resolve(here, "../ui-fx-income/stand.mjs")], bundle: true, write: false, outdir: "out", platform: "browser",
  alias: { react: resolve(modules, "react"), "react-dom": resolve(modules, "react-dom") },
});
const head = "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS,OBS_CONF,OBS_PRE_BREAK,OBS_COM,TIME_FORMAT,BREAKS,COLLECTION,COMPILING_ORG";
const shift = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const realFetch = globalThis.fetch;
const cleanup = [() => { globalThis.fetch = realFetch; }];
const t = { mock: { timers: { enable() {} } }, after: fn => cleanup.push(fn) };
const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
await stand.issue("2026-10-31", [{ description: "Backend development, October 2026", minor: "360000" }]);
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const errors = [];
const open = async page => {
  await page.setContent('<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>');
  await page.evaluate(account => {
    window.ledgerSession = { scopes: ["archive", "registry", "time", "expenses"], expiresAt: Date.now() + 3_600_000 };
    window.ledgerAccount = account;
  }, stand.account);
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  await page.getByRole("button", { name: "Карточка счёта № DEV/2026/1", exact: true }).click();
  return page.getByRole("form", { name: "Курс счёта" });
};
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => errors.push(error.message));
  await page.exposeFunction("ledgerRpc", (method, input) => stand.call(method, input));

  let form = await open(page);
  await form.getByRole("note").getByText("Ждёт официального курса ЕЦБ: курс подставится сам после загрузки курсов.", { exact: true }).waitFor();
  await page.screenshot({ path: resolve(shots, "auto-rate-waiting.png"), fullPage: true });

  // The ECB stand-in: every working day asked (the stand's clock is not frozen), 1.1172 on 30.10.2026, 1.1000 otherwise.
  globalThis.fetch = async target => {
    const url = new URL(String(target));
    const rows = [];
    for (let day = url.searchParams.get("startPeriod") ?? ""; day <= (url.searchParams.get("endPeriod") ?? ""); day = shift(day, 1)) {
      const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
      if (weekday !== 0 && weekday !== 6) rows.push(`EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,${day},${day === "2026-10-30" ? "1.1172" : "1.1000"},A,F,,,P1D,,A,`);
    }
    return new Response(rows.length ? [head, ...rows].join("\n") : "", { status: 200, headers: { "content-type": "text/csv" } });
  };
  const loaded = await stand.call("spainTax.refreshEcbRates");
  assert.equal(loaded.last.error, null);
  assert.deepEqual((await stand.call("spainTax.saleRates")).map(row => [row.rate, row.on]), [["1.1172", "2026-10-30"]]);

  form = await open(page);
  await form.getByText("Курс для IVA и начисления: 1,1172 USD за 1 EUR от 30.10.2026 (ЕЦБ, официальный справочный курс (cambio oficial, ст. 36 Ley 46/1998) — подставлен автоматически).",
    { exact: true }).waitFor();
  await form.getByText("Курс подставлен Ledger из официального курса ЕЦБ. Свой курс заменяет его — после этого Ledger курс счёта не трогает.", { exact: true }).waitFor();
  assert.equal(await form.getByRole("note").count(), 0);
  // The form offers the official source without Ledger's mark: what the owner saves is the owner's.
  assert.equal(await form.getByLabel("Источник курса", { exact: true }).inputValue(), "ЕЦБ, официальный справочный курс (cambio oficial, ст. 36 Ley 46/1998)");
  await page.screenshot({ path: resolve(shots, "auto-rate-desktop.png"), fullPage: true });
  // The owner replaces it: 0,9050 EUR за 1 USD; Ledger's note is gone, a later load leaves it.
  await form.getByLabel("Котировка", { exact: true }).selectOption("eur_per_unit");
  await form.getByLabel("Курс, EUR за 1 USD", { exact: true }).fill("0,9050");
  await form.getByLabel("Источник курса", { exact: true }).fill("Banco de España, tipo vendedor");
  await page.getByRole("button", { name: "Изменить курс", exact: true }).click();
  await page.getByText("Курс счёта сохранён: 303 и книги считают счёт в EUR по нему.", { exact: true }).waitFor();
  await page.getByText("Курс для IVA и начисления: 0,9050 EUR за 1 USD от 30.10.2026 (Banco de España, tipo vendedor).", { exact: true }).waitFor();
  assert.equal(await page.getByText(/^Курс подставлен Ledger/u).count(), 0);
  await stand.call("spainTax.refreshEcbRates");
  assert.deepEqual((await stand.call("spainTax.saleRates")).map(row => [row.rate, row.on, row.source, row.direction ?? null]),
    [["0.9050", "2026-10-30", "Banco de España, tipo vendedor", null]]);

  await page.setViewportSize({ width: 390, height: 844 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `горизонтальная прокрутка ${overflow}px`);
  await page.screenshot({ path: resolve(shots, "auto-rate-mobile.png"), fullPage: true });
  assert.deepEqual(errors, []);
  console.log("ui-auto-rate: ok");
} catch (error) {
  const page = browser.contexts()[0]?.pages()[0];
  if (page) await page.screenshot({ path: resolve(shots, "auto-rate-failure.png"), fullPage: true });
  throw error;
} finally {
  await browser.close();
  for (const fn of cleanup.reverse()) await fn();
}
