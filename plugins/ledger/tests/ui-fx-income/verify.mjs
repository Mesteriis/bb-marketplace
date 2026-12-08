// FX income in a real browser over the plugin's own server (fake BB host, synthetic data): a USD invoice of 3 600,00 paid
// by a receipt of 3 300,00 € the bank credited after its fee of 15,24 € — the owner says the receipt covered 3 600,00 USD;
// the preview names the bank's euros, fee and rate; the debt is closed in USD. Then the form at a narrow width.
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
  entryPoints: [resolve(here, "stand.mjs")], bundle: true, write: false, outdir: "out", platform: "browser",
  alias: { react: resolve(modules, "react"), "react-dom": resolve(modules, "react-dom") },
});
const cleanup = [];
const t = { mock: { timers: { enable() {} } }, after: fn => cleanup.push(fn) };
const stand = await fxStand(t, [{ id: "r1", date: "2026-11-20", amount: "3300.00" }], "2026-11-25T10:00:00Z");
await stand.issue("2026-11-03", [{ description: "Backend development, October 2026", minor: "360000" }], "2026-10");
// Issued after the receipt: its share is a prepayment, and the preview says so.
await stand.issue("2026-11-24", [{ description: "Support, November 2026", minor: "50000" }]);
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => errors.push(error.message));
  await page.exposeFunction("ledgerRpc", (method, input) => stand.call(method, input));
  await page.setContent('<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>');
  await page.evaluate(account => {
    window.ledgerSession = { scopes: ["archive", "registry", "time", "expenses"], expiresAt: Date.now() + 3_600_000 };
    window.ledgerAccount = account;
  }, stand.account);
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  const button = name => page.getByRole("button", { name, exact: true });

  // The owner's rate of the USD invoice at its devengo day: not set yet, then saved from the card.
  await button("Карточка счёта № DEV/2026/1").click();
  const rateForm = page.getByRole("form", { name: "Курс счёта" });
  await rateForm.getByText("Курс не задан: в 303 и книгах счёт — «нужна сумма в EUR». Официальный курс — справочный курс ЕЦБ на день операции 03.11.2026 (cambio oficial, ст. 36 Ley 46/1998).",
    { exact: true }).waitFor();
  // No source is put in for the owner (review 1 of the ECB rate slice, finding 1): the owner names it.
  assert.equal(await rateForm.getByLabel("Источник курса", { exact: true }).inputValue(), "");
  await rateForm.getByLabel("Курс, EUR за 1 USD", { exact: true }).fill("0,9050");
  await rateForm.getByLabel("Источник курса", { exact: true }).fill("Banco de España, tipo vendedor");
  await button("Сохранить курс").click();
  await page.getByText("Курс счёта сохранён: 303 и книги считают счёт в EUR по нему.", { exact: true }).waitFor();
  await page.getByText("Курс для IVA и начисления: 0,9050 EUR за 1 USD от 03.11.2026 (Banco de España, tipo vendedor).", { exact: true }).waitFor();
  assert.deepEqual((await stand.call("spainTax.saleRates")).map(row => [row.rate, row.on, row.source]),
    [["0.9050", "2026-11-03", "Banco de España, tipo vendedor"]]);
  await page.screenshot({ path: resolve(shots, "fx-income-rate.png"), fullPage: true });
  await button("Карточка счёта № DEV/2026/1").click();

  await button("Привязать поступление").click();
  const form = page.getByRole("form", { name: "Привязка поступления к счетам" });
  await form.getByLabel("Покрыто в USD", { exact: true }).fill("3 600,00");
  await form.getByLabel("Комиссия банка, EUR", { exact: true }).fill("15,24");
  await form.getByLabel(/^Счёт № DEV\/2026\/1 от 03\.11\.2026 · остаток 3\s600,00\s\$/u).fill("3100");
  await form.getByLabel(/^Счёт № DEV\/2026\/2 от 24\.11\.2026 · остаток 500,00\s\$/u).fill("500");
  await button("Показать распределение").click();
  const preview = page.getByRole("status", { name: "Предпросмотр распределения" });
  await preview.getByText(/^Счёт № DEV\/2026\/1: 3\s100,00\s\$, останется 500,00\s\$$/u).waitFor();
  await preview.getByText(/^Счёт № DEV\/2026\/2: 500,00\s\$, останется 0,00\s\$$/u).waitFor();
  await preview.getByRole("note").getByText("Поступление 20.11.2026 раньше счёта DEV/2026/2 от 24.11.2026: это предоплата — квитанция будет датирована днём поступления.",
    { exact: true }).waitFor();
  await preview.getByText(/^Банк зачислил 3\s300,00\s€, комиссия 15,24\s€ · курс банка 0,9209 EUR за 1 USD$/u).waitFor();
  await page.screenshot({ path: resolve(shots, "fx-income-desktop.png"), fullPage: true });
  await button("Связать поступление").click();
  await page.getByText("Поступление связано со счетами.", { exact: true }).waitFor();
  assert.deepEqual((await stand.call("settlements.openInvoices", stand.scope)).map(row => row.restMinor), ["50000"]);

  // Narrow pane: the form with the covered amount fits.
  await page.setViewportSize({ width: 390, height: 844 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `горизонтальная прокрутка ${overflow}px`);
  await page.screenshot({ path: resolve(shots, "fx-income-mobile.png"), fullPage: true });
  assert.deepEqual(errors, []);
  console.log("ui-fx-income: ok");
} catch (error) {
  const page = browser.contexts()[0]?.pages()[0];
  if (page) {
    await page.screenshot({ path: resolve(shots, "fx-income-failure.png"), fullPage: true });
    console.error("Видимые ошибки:", await page.locator("[role=alert], .ledger-feedback").allTextContents());
  }
  throw error;
} finally {
  await browser.close();
  for (const fn of cleanup.reverse()) await fn();
}
