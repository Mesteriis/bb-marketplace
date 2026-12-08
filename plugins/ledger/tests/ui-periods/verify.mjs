// «Периоды» (K3a) in a real browser over the plugin's own server (fake BB host, synthetic data): the year with its quarters
// and months, a quarter filed by 303 recorded without its declaration in the archive (the guard's finding, named by the
// quarter), a 130 in the archive with a purchase entered after it («изменено после заморозки», the way to its section); no
// button to close anything; the same screen at 390 px.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { settlementStand } from "../settlements/fixture.ts";
import { recordFiling } from "../settlements/filing.ts";
import { ledgerDay } from "../../src/core/settlements/ledger-day.ts";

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
const t = { mock: { timers: { enable() {}, setTime() {} } }, after: fn => cleanup.push(fn) };
const today = ledgerDay();
const year = Number(today.slice(0, 4));
const stand = await settlementStand(t, []);
await stand.issue(`${year}-01-05`, [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
await recordFiling(stand.call, "303", year, 1, `${year}-04-15`);
await stand.call("taxArchive.add", { kind: "period", id: "p2", taxpayerId: "biz", year, code: "2T" });
await stand.call("taxArchive.add", { kind: "document", id: "d2", periodId: "p2", name: "130-2T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
await stand.call("taxArchive.add", { kind: "declaration", id: "decl2", periodId: "p2", model: "130", formVersion: String(year), documentId: "d2", filingYear: year,
  filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "late", supplier: "SYNTHTOOLS SL", category: "other",
  date: `${year}-05-20`, minor: "24200", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
await stand.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "late", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
  vatNumber: null, reference: "ST-9" });
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(8000);
  page.on("pageerror", error => errors.push(error.message));
  await page.exposeFunction("ledgerRpc", (method, input) => stand.call(method, input));
  await page.setContent('<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>');
  await page.evaluate(() => { window.ledgerSession = { scopes: ["archive", "registry", "expenses"], expiresAt: Date.now() + 3_600_000 }; });
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  const screen = page.getByRole("region", { name: "Периоды" });
  const finding = screen.getByRole("listitem").filter({ hasText: `Подача 303 за I квартал ${year} записана, а декларации в архиве AEAT нет` });
  assert.equal(await finding.textContent(), `I квартал ${year}. Подача 303 за I квартал ${year} записана, а декларации в архиве AEAT нет: дата закрытия (выпуск исправлений, правила) её не видит.`);
  const yearBlock = screen.getByRole("region", { name: `${year} год` });
  await yearBlock.getByRole("heading", { name: `${year} год Открыт` }).waitFor();
  // The first quarter, filed by 303: its months filed, the freeze named.
  await yearBlock.locator("summary", { hasText: new RegExp(`^I квартал ${year} · Подан`, "u") }).click();
  const first = yearBlock.getByRole("list", { name: `Заморозки: I квартал ${year}` });
  await first.getByText(`Модель 303: подача записана · 15.04.${year}`, { exact: true }).waitFor();
  const months = yearBlock.getByRole("list", { name: `Месяцы: I квартал ${year}` });
  assert.equal(await months.getByText("Подан", { exact: true }).count(), 3);
  // The second, 130 in the archive: a purchase after it — a change with the way to «IRPF».
  await yearBlock.locator("summary", { hasText: new RegExp(`^II квартал ${year} · Подан · изменено после заморозки: \\d+$`, "u") }).click();
  const changes = yearBlock.getByRole("list", { name: `Изменено после заморозки: II квартал ${year}` });
  await changes.getByText(`После подачи 130 за II квартал ${year}: Synthtools SL — 200,00 €`, { exact: true }).waitFor();
  await changes.getByRole("button", { name: "Открыть раздел документа late" }).click();
  assert.equal(await page.evaluate(() => window.ledgerNavigated), "irpf");
  // Nothing closes here.
  assert.equal(await screen.getByRole("button", { name: /Закрыть|Открыть период|Переоткрыть/u }).count(), 0);
  await page.screenshot({ path: resolve(shots, "periods-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await yearBlock.waitFor();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `горизонтальная прокрутка ${overflow}px`);
  await page.screenshot({ path: resolve(shots, "periods-mobile.png"), fullPage: true });
  assert.deepEqual(errors, []);
  console.log("ui-periods: ok");
} catch (error) {
  const page = browser.contexts()[0]?.pages()[0];
  if (page) await page.screenshot({ path: resolve(shots, "periods-failure.png"), fullPage: true });
  throw error;
} finally {
  await browser.close();
  for (const fn of cleanup.reverse()) await fn();
}
