// «Книги» (K2a, review 1) in a real browser over the plugin's own server (fake BB host, synthetic data): before posting the
// books already agree with the calculations (they count the documents) and the guard says what waits; «Провести», the tabs
// and the period, the running quarter's depreciation as an estimate, the way to a document's section, one book in the
// columns of the AEAT format with what it lacks; a correction after the payment — the calculation's known defect (the
// client's advance counted as income) shown as a difference, never hidden; then the same screen at 390 px. Review 3: the
// year switched to devengo — IRPF not reconciled (its own state with the reason, never «Сходятся»), the issued book's
// income not summed, the same note — at 1280 and 390 px.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { settlementStand } from "../settlements/fixture.ts";
import { rectify } from "../settlements/filing.ts";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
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
// The stand's clock is the real one: the documents are dated in the past of today — the plugin's day (Madrid), not UTC's:
// between 23:00 and 24:00 UTC they differ and a correction dated by UTC would be refused as before today.
const today = ledgerDay();
const year = Number(today.slice(0, 4));
const stand = await settlementStand(t, [{ id: "r1", date: `${year}-01-10`, amount: "7744.00" }]);
const invoice = await stand.issue(`${year}-01-05`, [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "tool", supplier: "SYNTHTOOLS SL", category: "other",
  date: `${year}-01-15`, minor: "24200", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
await stand.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "tool", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
  vatNumber: null, reference: "ST-1" });
await stand.call("irpf.saveAsset", { id: null, title: "Монитор (синтетика)", group: "information", inServiceOn: `${year}-01-02`, isNew: true, source: null, costMinor: "120000" });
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

  // Not posted yet: the books are counted from the documents and agree with the calculations; 6 entries wait (the invoice,
  // its collection, the purchase, depreciation of three closed quarters).
  await button("Провести: записей 6").waitFor();
  await metrics.getByText("Сходятся", { exact: true }).waitFor();
  await metrics.getByText("ждёт «Провести»: 6", { exact: true }).waitFor();
  await page.getByText("В книге пока нет записей за период: нажмите «Провести».", { exact: true }).waitFor();

  await button("Провести: записей 6").click();
  await page.getByText("Проведено записей: 6. Прежние записи не меняются — изменения проведены сторно или по разнице.", { exact: true }).waitFor();
  await button("Проведено").waitFor();
  await metrics.getByText("Без ошибок", { exact: true }).waitFor();
  const entries = page.getByRole("table", { name: "Записи: Счета выставленные и доходы" });
  const texts = table => table.locator("tbody tr").evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.innerText.replace(/\s+/gu, " ").trim())));
  assert.deepEqual(await texts(entries), [
    ["5", `05.01.${year}`, `Счёт DEAL/${year}/1`, "Синтетический клиент · DE999999999", "6 400,00 €", "21 %", "1 344,00 €", "—"],
    ["4", `10.01.${year}`, `Поступление DEAL/${year}/1`, "Синтетический клиент · DE999999999", "—", "—", "—", "6 400,00 €"],
  ]);
  const totals = page.getByRole("table", { name: `Итоги: Счета выставленные и доходы, ${year}` });
  await totals.getByRole("row").filter({ hasText: `${year} год` }).getByText("1 344,00 €", { exact: true }).waitFor();

  // The period and the other books; a row opens its document's section.
  await page.getByLabel("Период", { exact: true }).selectOption({ label: "II квартал" });
  await page.getByText("Записей за период нет.", { exact: true }).waitFor();
  await page.getByLabel("Период", { exact: true }).selectOption({ label: "Год" });
  await page.getByRole("tab", { name: "Счета полученные и расходы", exact: true }).click();
  const received = page.getByRole("table", { name: "Записи: Счета полученные и расходы" });
  await received.getByRole("button", { name: "Покупка ST-1 — открыть раздел «Расходы и компенсации»", exact: true }).click();
  assert.equal(await page.evaluate(() => window.ledgerNavigated), "expenses");
  await received.getByRole("cell", { name: "42,00 €", exact: true }).waitFor();
  // Keyboard: the tabs move with the arrows. Investment goods: three closed quarters recorded, the running one an estimate.
  await page.getByRole("tab", { name: "Счета полученные и расходы", exact: true }).press("ArrowRight");
  await page.getByRole("tab", { name: "Основные средства", exact: true, selected: true }).waitFor();
  const assets = page.getByRole("table", { name: "Записи: Основные средства" });
  await assets.locator("tbody tr").nth(2).waitFor();
  assert.equal(await assets.locator("tbody tr").count(), 3);
  await page.getByRole("table", { name: "Текущий квартал — оценка, в книгу не проведено" }).getByText("Монитор (синтетика)", { exact: true }).waitFor();
  await page.getByRole("tab", { name: "Основные средства", exact: true }).press("ArrowRight");
  await page.getByRole("tab", { name: "Провизии и суплидо", exact: true, selected: true }).waitFor();
  await page.getByRole("tab", { name: "Провизии и суплидо", exact: true }).press("ArrowRight");

  // One book in the columns of the AEAT format: its file name by the format's rule, and what the file lacks.
  const [download] = await Promise.all([page.waitForEvent("download"), button("Выгрузить книгу").click()]);
  assert.equal(download.suggestedFilename(), `${year}X1234567LUСинтетический предприниматель.xlsx`);
  await page.getByText(`Книга «Счета выставленные и доходы» за ${year} год выгружена по колонкам формата AEAT. Перед загрузкой в AEAT дополните:`, { exact: true }).waitFor();
  await page.getByRole("list", { name: "Чего нет в файле" }).getByText("«Actividad» (код, тип, эпиграф IAE) не заполнена: в карточке дела этих данных нет.", { exact: true }).waitFor();
  await page.screenshot({ path: resolve(shots, "books-desktop.png"), fullPage: true });

  // A correction after the payment leaves the client an advance of 54,84: the books count the income as the base (6 354,68),
  // the calculation counts the advance in (6 409,52) — a difference without an explanation, its known defect.
  await rectify(stand, invoice.id, today, "-4532");
  await page.evaluate(() => document.getElementById("root")?.remove());
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<div id="root"></div>'));
  await mount();
  const differences = page.getByRole("table", { name: "Расхождения книг и расчётов" });
  await differences.locator("tbody tr").first().waitFor();
  assert.deepEqual((await texts(differences)).map(row => row.slice(0, 5)), [
    ["IRPF", String(year), "доход (сбор года модели 130)", "6 354,68 €", "6 409,52 €"],
    ["IRPF", String(year), "доход (модель 100)", "6 354,68 €", "6 409,52 €"],
  ]);
  assert.equal(await differences.getByText("Расхождение: книга и расчёт считают по-разному — проверьте документы и норму.", { exact: true }).count(), 2);
  await metrics.getByText("Есть расхождения", { exact: true }).waitFor();
  await button("Провести: записей 3").click();
  await page.getByText("Проведено записей: 3. Прежние записи не меняются — изменения проведены сторно или по разнице.", { exact: true }).waitFor();
  // The correction under its own number, the collection's IRPF part reversed and posted anew.
  await entries.getByRole("button", { name: `Счёт DEAL/${year}/R/1 — открыть раздел «Счета»`, exact: true }).waitFor();
  await entries.getByText("Сторно записи № 4", { exact: true }).waitFor();

  // Narrow pane: nothing runs off to the side.
  await page.setViewportSize({ width: 390, height: 844 });
  await entries.waitFor();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `горизонтальная прокрутка ${overflow}px`);
  await page.screenshot({ path: resolve(shots, "books-mobile.png"), fullPage: true });

  // Devengo (review 3 of K2a, 1–2): the year's IRPF is not reconciled — «IRPF не сверяется» with the reason, not «Сходятся»;
  // the issued book shows no IRPF income, the same note instead.
  await stand.call("irpf.saveSettings", { ...defaultSettings(year), incomeCriterion: "accrual" });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => document.getElementById("root")?.remove());
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<div id="root"></div>'));
  await mount();
  await metrics.getByText("IRPF не сверяется", { exact: true }).waitFor();
  await metrics.getByText(`начисление: ${year}`, { exact: true }).waitFor();
  assert.equal(await metrics.getByText("Сходятся", { exact: true }).count(), 0);
  const note = "Сверка при начислении пока не выполняется: книга относит доход к дате операции, а расчёт — к периоду IVA, куда документ поставило размещение (исправление в следующем году, поздний импорт). Отличить дефект книги от такого сдвига по суммам года нельзя, поэтому IRPF этого года не сравнивается; 303 и 349 сверяются как обычно.";
  await page.getByRole("region", { name: "Сверка при начислении пока не выполняется" }).or(page.getByLabel("Сверка при начислении пока не выполняется")).first().waitFor();
  await page.getByText(`Годы по начислению: ${year}.`, { exact: true }).waitFor();
  await page.getByRole("tab", { name: "Счета выставленные и доходы", exact: true }).click();
  const issuedTotals = page.getByRole("table", { name: `Итоги: Счета выставленные и доходы, ${year}` });
  const yearRow = (await texts(issuedTotals)).find(row => row[0] === `${year} год`);
  assert.equal(yearRow[3], "—", `доход IRPF при начислении: ${yearRow}`);
  // The reconciliation's note once; under the totals — what «—» means, without repeating it.
  assert.equal(await page.getByText(note, { exact: true }).count(), 1);
  await page.getByText("Доход IRPF при начислении не показан: итоги книги идут по периоду IVA, а доход при начислении относится к дате операции — сумма по периоду ввела бы в заблуждение. Почему IRPF не сверяется — в блоке сверки выше.", { exact: true }).waitFor();
  await page.screenshot({ path: resolve(shots, "books-accrual-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await issuedTotals.waitFor();
  const narrow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(narrow <= 0, `горизонтальная прокрутка при начислении ${narrow}px`);
  await page.screenshot({ path: resolve(shots, "books-accrual-mobile.png"), fullPage: true });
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
