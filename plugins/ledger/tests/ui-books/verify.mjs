// «Книги» (K2a) in a real browser over the plugin's own server (fake BB host, synthetic data): the books before posting
// (the guard and the reconciliation say what is not posted), «Провести», the tabs and the period, the way to a document,
// the AEAT workbook; a correction after posting named by the reconciliation and posted; then the same screen at 390 px.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { settlementStand } from "../settlements/fixture.ts";
import { rectify } from "../settlements/filing.ts";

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
// The stand's clock is the real one: the documents are dated in the past of today.
const today = new Date().toISOString().slice(0, 10);
const year = Number(today.slice(0, 4));
const stand = await settlementStand(t, [{ id: "r1", date: `${year}-01-10`, amount: "7744.00" }]);
const invoice = await stand.issue(`${year}-01-05`, [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "tool", supplier: "SYNTHTOOLS SL", category: "other",
  date: `${year}-01-15`, minor: "24200", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
await stand.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "tool", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
  vatNumber: null, reference: "ST-1" });
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  page.setDefaultTimeout(8000);
  page.on("pageerror", error => errors.push(error.message));
  await page.exposeFunction("ledgerRpc", (method, input) => stand.call(method, input));
  await page.setContent('<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>');
  await page.evaluate(() => { window.ledgerSession = { scopes: ["archive", "registry", "expenses"], expiresAt: Date.now() + 3_600_000 }; });
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  const mount = () => page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  await mount();
  const button = name => page.getByRole("button", { name, exact: true });
  const metrics = page.getByRole("region", { name: "Сверка с расчётами" });

  // Not posted yet: 4 entries wait; the guard names every document not posted.
  await button("Провести: записей 4").waitFor();
  await metrics.getByText("Есть расхождения", { exact: true }).waitFor();
  await metrics.getByText("Ошибок: 4", { exact: true }).waitFor();
  await page.getByText("В книге пока нет записей за период: нажмите «Провести».", { exact: true }).waitFor();

  await button("Провести: записей 4").click();
  await page.getByText("Проведено записей: 4. Прежние записи не меняются — изменения проведены сторно.", { exact: true }).waitFor();
  await button("Проведено").waitFor();
  await metrics.getByText("Сходятся", { exact: true }).waitFor();
  await metrics.getByText("Без ошибок", { exact: true }).waitFor();
  const entries = page.getByRole("table", { name: "Записи: Счета выставленные и доходы" });
  assert.deepEqual(await entries.locator("tbody tr").evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.innerText.replace(/\s+/gu, " ").trim()))), [
    ["1", `10.01.${year}`, "Поступление · Synthetic client payment", "—", "—", "—", "—", "6 400,00 €"],
    ["2", `05.01.${year}`, "Счёт DEAL/2026/1".replace("2026", String(year)), "Синтетический клиент · DE999999999", "6 400,00 €", "21 %", "1 344,00 €", "—"],
  ]);
  const totals = page.getByRole("table", { name: `Итоги: Счета выставленные и доходы, ${year}` });
  await totals.getByRole("row").filter({ hasText: `${year} год` }).getByText("1 344,00 €", { exact: true }).waitFor();

  // The period and the other book; a row opens its document.
  await page.getByLabel("Период", { exact: true }).selectOption({ label: "II квартал" });
  await page.getByText("Записей за период нет.", { exact: true }).waitFor();
  await page.getByLabel("Период", { exact: true }).selectOption({ label: "Год" });
  await page.getByRole("tab", { name: "Счета полученные и расходы", exact: true }).click();
  const received = page.getByRole("table", { name: "Записи: Счета полученные и расходы" });
  await received.getByText("Покупка ST-1", { exact: true }).waitFor();
  await received.getByRole("cell", { name: "42,00 €", exact: true }).waitFor();
  await received.getByRole("button", { name: "К документу: Покупка ST-1", exact: true }).click();
  assert.equal(await page.evaluate(() => window.ledgerNavigated), "expenses");
  // Keyboard: the tabs move with the arrows.
  await page.getByRole("tab", { name: "Счета полученные и расходы", exact: true }).press("ArrowRight");
  await page.getByRole("tab", { name: "Основные средства", exact: true, selected: true }).waitFor();

  // The workbook of the year in the AEAT format.
  const [download] = await Promise.all([page.waitForEvent("download"), button("Выгрузить XLSX (AEAT)").click()]);
  assert.equal(download.suggestedFilename(), `${year} libros registro.xlsx`);
  await page.getByText(`Книги ${year} года выгружены в XLSX по формату AEAT.`, { exact: true }).waitFor();
  await page.screenshot({ path: resolve(shots, "books-desktop.png"), fullPage: true });

  // A correction after posting: the reconciliation names the document and both sums; «Провести» posts it.
  await rectify(stand, invoice.id, today, "-4532");
  await page.evaluate(() => document.getElementById("root")?.remove());
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<div id="root"></div>'));
  await mount();
  const differences = page.getByRole("table", { name: "Расхождения книг и расчётов" });
  await differences.getByRole("cell", { name: "база −45,32 €, IVA −9,52 €", exact: true }).waitFor();
  // The correction lowers the invoice's IVA: the IRPF income of the payment (receipt less the invoice's IVA) changes too.
  assert.deepEqual(await differences.locator("tbody tr").evaluateAll(rows => rows.map(row => [...row.cells].slice(0, 5).map(cell => cell.innerText.trim()))), [
    ["303", `I квартал ${year}`, "Синтетический клиент", "нет", "база −45,32 €, IVA −9,52 €"],
    ["IRPF", String(year), "доход (130 / цель года)", "6 400,00 €", "6 409,52 €"],
    ["IRPF", String(year), "доход (модель 100)", "6 400,00 €", "6 409,52 €"],
  ]);
  assert.equal(await differences.getByText("Расхождение: книга не совпадает с расчётом — проверьте документ.", { exact: true }).count(), 3);
  await metrics.getByText("Есть расхождения", { exact: true }).waitFor();
  await button("Провести: записей 3").click();
  await page.getByText("Проведено записей: 3. Прежние записи не меняются — изменения проведены сторно.", { exact: true }).waitFor();
  await metrics.getByText("Сходятся", { exact: true }).waitFor();
  // The correction under its own number, the payment's IRPF part reversed and posted anew.
  await entries.getByRole("button", { name: `К документу: Счёт DEAL/${year}/R/1`, exact: true }).waitFor();
  await entries.getByText("Сторно записи № 1", { exact: true }).waitFor();

  // Narrow pane: nothing runs off to the side.
  await page.setViewportSize({ width: 390, height: 844 });
  await entries.waitFor();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `горизонтальная прокрутка ${overflow}px`);
  await page.screenshot({ path: resolve(shots, "books-mobile.png"), fullPage: true });
  assert.deepEqual(errors, []);
  console.log("ui-books: ok");
} catch (error) {
  const page = browser.contexts()[0]?.pages()[0];
  if (page) {
    await page.screenshot({ path: resolve(shots, "books-failure.png"), fullPage: true });
    console.error("Видимые ошибки:", await page.locator("[role=alert]").allTextContents());
  }
  throw error;
} finally {
  await browser.close();
  for (const fn of cleanup.reverse()) await fn();
}
