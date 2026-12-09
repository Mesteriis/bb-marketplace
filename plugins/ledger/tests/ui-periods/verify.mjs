// «Периоды» (K3a) in a real browser over the plugin's own server (fake BB host, synthetic data): the year with its quarters
// and months, a quarter filed by 303 recorded without its declaration in the archive (the guard's finding, named by the
// quarter), a 130 in the archive with a purchase entered after it («изменено после заморозки», the way to its section).
// K3b: the third quarter closed without filing through its preview dialog (keyboard: focus on «Отмена», Escape closes and
// gives the focus back), its journal; reopened with a reason the dialog requires; a filed quarter has no such buttons. At
// 1280 and 390, light and dark.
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
// The closing dialog on real-sized data (the coordinator's probe): 32 warnings in the third quarter — 31 invoices of one
// client on different days with different sums, and a purchase of a supplier with a long name.
for (let index = 0; index < 31; index++) {
  const day = new Date(Date.UTC(year, 6, 1 + index * 3)).toISOString().slice(0, 10);
  await stand.issue(day, [{ description: "Консультации", minor: String(10000 + index * 1234), vat: "domestic" }], {}, false);
}
const longSupplier = "SYNTHETIC INTERNATIONAL CONSULTING AND ENGINEERING SERVICES FOR VERY LONG NAMES SOCIEDAD LIMITADA";
await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "long", supplier: longSupplier, category: "other",
  date: `${year}-09-20`, minor: "12100", currency: "EUR", basis: "Servicio (sintético)", vat: { baseMinor: "10000", rate: "21", vatMinor: "2100" } } });
await stand.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "long", regime: "es_vat", supplierName: longSupplier, country: "ES",
  vatNumber: null, reference: "SL-2026-000000000000000000042" });
// K3c-1 review, item 6; K3c-3 (review r2): 1 000 lines «отказал бы» in the first quarter (synthetic, straight into the
// table): the quarter shows its count and the 10 latest; «Показать ещё» brings portions of 200 after the last line seen, the
// list in its own scrolled region — the page does not grow by tens of thousands of pixels.
{
  const { periodDryDdl, periodDryTable } = await import("../../src/adapters/bb/periods/dry.ts");
  const db = stand.bb.storage.database();
  db.exec(periodDryDdl);
  const insert = db.prepare(`INSERT INTO ${periodDryTable} (id, body) VALUES (?, ?)`);
  for (let n = 1; n <= 1000; n++) {
    const line = { id: `synthetic-${n}`, at: `${year}-04-20T10:${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}.000Z`,
      action: "expense.edit", document: `expense:_general:s${n}`, day: `${year}-02-10`, period: `I квартал ${year}`, state: "filed", kind: "storno",
      text: `Синтетика ${n}: I квартал ${year} подан (303): правка расхода датой 10.02.${year} не меняет его — исправление сторно в открытом периоде со ссылкой на документ.`,
      path: "Сторно" };
    insert.run(line.id, JSON.stringify(line));
  }
}
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(8000);
  page.on("pageerror", error => errors.push(error.message));
  await page.exposeFunction("ledgerRpc", (method, input) => stand.call(method, input));
  const mount = async () => {
    await page.setContent('<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>');
    await page.evaluate(() => { window.ledgerSession = { scopes: ["archive", "registry", "expenses"], expiresAt: Date.now() + 3_600_000 }; });
    await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
    await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  };
  await mount();
  const screen = page.getByRole("region", { name: "Периоды" });
  const finding = screen.getByRole("listitem").filter({ hasText: `Подача 303 за I квартал ${year} записана, а декларации в архиве AEAT нет` });
  assert.equal(await finding.textContent(), `I квартал ${year}. Подача 303 за I квартал ${year} записана, а декларации в архиве AEAT нет: дата закрытия (выпуск исправлений, правила) её не видит.`);
  const yearBlock = screen.getByRole("region", { name: `${year} год` });
  await yearBlock.getByRole("heading", { name: `${year} год Открыт` }).waitFor();
  // The first quarter, filed by 303: its months filed, the freeze named.
  await yearBlock.locator("summary", { hasText: new RegExp(`^I квартал ${year} · Подан.* · K3c отказал бы: 1000$`, "u") }).click();
  const firstWould = yearBlock.getByLabel(`K3c отказал бы: I квартал ${year}`, { exact: true }).first();
  const firstRows = firstWould.getByRole("listitem");
  assert.equal(await firstWould.locator("p").textContent(),
    "K3c отказал бы: 1000, показаны последние 10. Сейчас ничего не запрещается — это сухой режим: так выглядели бы отказы, когда их включат.");
  assert.equal(await firstRows.count(), 10);
  assert.ok((await firstRows.first().textContent()).startsWith("Синтетика 1000: "));
  assert.ok((await firstRows.last().textContent()).startsWith("Синтетика 991: "));
  const firstQuarter = yearBlock.locator("details").filter({ has: page.locator("summary", { hasText: new RegExp(`^I квартал ${year} · `, "u") }) });
  for (const [width, height] of [[1280, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      const box = await firstWould.evaluate(element => Math.round(element.getBoundingClientRect().height));
      // 10 lines, not 1 000: the block stays short (measured at 390: see the report).
      assert.ok(box < 2600, `${width}, ${colorScheme}: ${box}px`);
      console.log(`ui-periods: 1000 строк, блок «K3c отказал бы» ${width} ${colorScheme}: ${box}px`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 0, `горизонтальная прокрутка ${overflow}px на ${width}, ${colorScheme}`);
      await firstQuarter.screenshot({ path: resolve(shots, `periods-dry-120-${width}-${colorScheme}.png`) });
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  // «Показать ещё» by keyboard: portions of 200 after the last line seen; the focus stays on it, then moves to the count.
  await firstWould.getByRole("button", { name: "Показать ещё 200 (осталось 990)" }).focus();
  for (const [count, left] of [[210, 790], [410, 590], [610, 390], [810, 190]]) {
    await page.keyboard.press("Enter");
    await firstWould.getByRole("button", { name: `Показать ещё ${Math.min(200, left)} (осталось ${left})` }).waitFor();
    assert.equal(await firstRows.count(), count);
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), `Показать ещё ${Math.min(200, left)} (осталось ${left})`);
  }
  await page.keyboard.press("Enter");
  await firstWould.getByRole("button", { name: /^Показать ещё/u }).waitFor({ state: "detached" });
  assert.equal(await firstRows.count(), 1000);
  assert.ok((await firstRows.last().textContent()).startsWith("Синтетика 1: "));
  assert.equal(new Set(await firstRows.allTextContents()).size, 1000);
  assert.equal(await firstWould.locator("p").textContent(),
    "K3c отказал бы: 1000. Сейчас ничего не запрещается — это сухой режим: так выглядели бы отказы, когда их включат.");
  // The list scrolls inside its own named region; the page stays of its size at 1280 and 390.
  const region = firstWould.getByRole("region", { name: `K3c отказал бы: I квартал ${year} — все строки` });
  for (const [width, height] of [[1280, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    const box = await region.evaluate(element => ({ scroll: element.scrollHeight > element.clientHeight, tall: element.clientHeight <= window.innerHeight,
      focusable: element.tabIndex === 0 }));
    const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight);
    console.log(`ui-periods: 1000 строк раскрыты, высота страницы ${width}: ${pageHeight}px`);
    assert.deepEqual(box, { scroll: true, tall: true, focusable: true }, String(width));
    assert.ok(pageHeight < 12000, `${width}: ${pageHeight}px`);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), "P");
  const first = yearBlock.getByRole("list", { name: `Заморозки: I квартал ${year}` });
  await first.getByText(`Модель 303: подача записана · 15.04.${year}`, { exact: true }).waitFor();
  const months = yearBlock.getByRole("list", { name: `Месяцы: I квартал ${year}` });
  assert.equal(await months.getByText("Подан", { exact: true }).count(), 3);
  // K3 tails (K3a review, finding 5): a month of a filed quarter says why it is filed; a pending document stands under its month.
  assert.equal(await months.getByText("Своих заморозок нет: подан вместе с кварталом", { exact: true }).count(), 3);
  const january = yearBlock.getByRole("region", { name: `Изменено после заморозки: январь ${year}` });
  await january.getByRole("heading", { name: `январь ${year}: изменено после заморозки` }).waitFor();
  // Review of 6217464e: at 390 the sum and its sign stay on one line (no-break spaces).
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await january.getByRole("listitem").first().evaluate(item => {
    const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent.indexOf("1\u00a0210,00\u00a0€");
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + "1\u00a0210,00\u00a0€".length);
      return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size;
    }
    return 0;
  }), 1);
  await page.setViewportSize({ width: 1280, height: 900 });
  assert.equal(await january.getByRole("listitem").first().textContent().then(text => text.startsWith(`Не проведено в книгах: 05.01.${year} · Счёт DEAL/${year}/1 · Синтетический клиент · 1 210,00 €`)), true);
  // The second, 130 in the archive: a purchase after it — a change with the way to «IRPF».
  // K3c-1: the purchase entered after the filing and its classification — two lines «отказал бы» of the dry mode.
  await yearBlock.locator("summary", { hasText: new RegExp(`^II квартал ${year} · Подан · изменено после заморозки: \\d+ · K3c отказал бы: 2$`, "u") }).click();
  assert.equal(await screen.getByLabel("K3c (сухой режим)", { exact: true }).textContent(),
    "K3c отказал бы: 1002. Сейчас ничего не запрещается — строки ниже у своих периодов.");
  const would = yearBlock.getByLabel(`K3c отказал бы: II квартал ${year}`, { exact: true }).first();
  assert.equal(await would.locator("p").textContent(), "K3c отказал бы: 2. Сейчас ничего не запрещается — это сухой режим: так выглядели бы отказы, когда их включат.");
  const wouldTexts = await would.getByRole("listitem").allTextContents();
  assert.equal(wouldTexts.length, 2);
  // Newest first (K3c-1 review, item 6).
  assert.ok(wouldTexts[1].startsWith(`II квартал ${year} подан (130): расход датой 20.05.${year} записывается поздней записью в открытом периоде`), wouldTexts[1]);
  assert.ok(wouldTexts[0].startsWith(`II квартал ${year} подан (130): классификация счёта расхода датой 20.05.${year} не меняет его — исправление сторно`), wouldTexts[0]);
  const changes = yearBlock.getByRole("list", { name: `Изменено после заморозки: II квартал ${year}` });
  await changes.getByText(`После подачи 130 за II квартал ${year}: Synthtools SL — 200,00 €`, { exact: true }).waitFor();
  await changes.getByRole("button", { name: "Открыть раздел документа late" }).click();
  assert.equal(await page.evaluate(() => window.ledgerNavigated), "irpf");
  // A filed quarter is not closed without filing nor reopened here.
  const firstSummary = yearBlock.locator("summary", { hasText: new RegExp(`^I квартал ${year} · Подан`, "u") });
  assert.equal(await firstSummary.locator("xpath=..").getByRole("button", { name: /Закрыть без подачи|Переоткрыть/u }).count(), 0);
  // K3b: the third quarter, open, closed without filing.
  const third = yearBlock.locator("details").filter({ has: page.locator("summary", { hasText: new RegExp(`^III квартал ${year} · `, "u") }) });
  await third.locator("summary").click();
  const close = third.getByRole("button", { name: "Закрыть без подачи" });
  await close.click();
  const dialog = page.getByRole("dialog", { name: `Закрыть III квартал ${year} без подачи` });
  await dialog.getByText("Закрытие фиксирует состояние квартала и показывает «изменено после закрытия»; правки в закрытом квартале пока не запрещены.").waitFor();
  // K3c-3: the preview names the composition it fixes — 31 invoices of 1 000,00 + i·12,34 (8 838,10), the long supplier's purchase.
  const fixedRows = await dialog.getByRole("list", { name: `Будет зафиксировано: III квартал ${year}` }).getByRole("listitem").allTextContents();
  assert.ok(fixedRows.some(row => row.startsWith("Состав 303: продажи — 31, база 8 838,10 €, IVA ") && row.endsWith("; покупки — 1, база 100,00 €, IVA 21,00 €")), fixedRows.join("\n"));
  assert.ok(fixedRows.includes("Вычеты IRPF: строк 1 — 100,00 €"), fixedRows.join("\n"));
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Отмена");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Закрыть без подачи");
  // Review 2: «Отмена» returns the focus to the opener as Escape does.
  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: "Отмена" }).click();
  await dialog.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Закрыть без подачи");
  await page.keyboard.press("Enter");
  await dialog.waitFor();
  await page.addStyleTag({ content: ":root { color-scheme: light dark; background: Canvas; } @media (prefers-color-scheme: dark) { :root { --card: #121212; --foreground: #ededed; --background: #101010; } }" });
  // 32 warnings, each told apart (one client's invoices by day and sum); the list scrolls inside the dialog, the title and
  // the buttons stay in view, nothing scrolls sideways — at 1280 and 390, both schemes.
  const warnings = dialog.getByLabel("Предупреждения: 32", { exact: true }).getByRole("listitem");
  assert.equal(await warnings.count(), 32);
  const texts = await warnings.allTextContents();
  assert.equal(new Set(texts).size, 32);
  assert.deepEqual(texts.filter(text => text.includes("· Счёт DEAL/")).length, 31);
  assert.ok(texts.some(text => text.includes(longSupplier)), texts.join("\n"));
  const body = dialog.getByRole("region", { name: `Состав закрытия: III квартал ${year}` });
  for (const [width, height] of [[1280, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      const box = await body.evaluate(element => ({ scroll: element.scrollHeight > element.clientHeight, wide: element.scrollWidth - element.clientWidth }));
      assert.deepEqual(box, { scroll: true, wide: 0 }, `${width}, ${colorScheme}`);
      for (const control of [dialog.getByRole("heading", { name: `Закрыть III квартал ${year} без подачи` }), dialog.getByRole("button", { name: "Отмена" }),
        dialog.getByRole("button", { name: "Закрыть квартал" })]) {
        const rect = await control.boundingBox();
        assert.ok(rect && rect.y >= 0 && rect.y + rect.height <= height && rect.x >= 0 && rect.x + rect.width <= width, `${width}, ${colorScheme}: ${JSON.stringify(rect)}`);
      }
      const page_ = await page.evaluate(() => [document.documentElement.scrollWidth - document.documentElement.clientWidth,
        document.querySelector("dialog[open]").scrollWidth - document.querySelector("dialog[open]").clientWidth]);
      assert.deepEqual(page_, [0, 0], `горизонтальная прокрутка на ${width}, ${colorScheme}`);
      await page.screenshot({ path: resolve(shots, `periods-close-dialog-${width}-${colorScheme}.png`) });
    }
  }
  // The end of the list is reachable: scrolled to the bottom, the last warning is in the region's view.
  await body.evaluate(element => { element.scrollTop = element.scrollHeight; });
  assert.ok(await warnings.last().isVisible());
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Закрыть квартал");
  await page.keyboard.press("Enter");
  await dialog.waitFor({ state: "detached" });
  await yearBlock.locator("summary", { hasText: new RegExp(`^III квартал ${year} · Закрыт владельцем`, "u") }).waitFor();
  const closedThird = yearBlock.locator("details").filter({ has: page.locator("summary", { hasText: new RegExp(`^III квартал ${year} · Закрыт владельцем`, "u") }) });
  // Review 2: the opener is gone after the confirmation — the focus is on the quarter's action that took its place.
  await closedThird.getByRole("button", { name: "Переоткрыть" }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Переоткрыть");
  if (!await closedThird.evaluate(element => element.open)) await closedThird.locator("summary").first().click();
  await closedThird.locator("summary", { hasText: `Журнал периода: III квартал ${year}: записей 1` }).click();
  await closedThird.getByText("Закрыто: Квартал закрыт без подачи", { exact: true }).waitFor();
  // Reopened: the reason is required.
  const reopen = page.getByRole("dialog", { name: `Переоткрыть III квартал ${year}` });
  // Review 1, item 6: Escape returns the focus to the button that opened the dialog — for this dialog too.
  await closedThird.getByRole("button", { name: "Переоткрыть" }).click();
  await reopen.waitFor();
  // Initial focus (review of 917a694a): a dialog with a field — its first field; the closing dialog without one — «Отмена» (above).
  assert.equal(await reopen.getByLabel("Причина переоткрытия").evaluate(element => element === document.activeElement), true);
  await page.keyboard.press("Escape");
  await reopen.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Переоткрыть");
  await closedThird.getByRole("button", { name: "Переоткрыть" }).click();
  await reopen.getByRole("button", { name: "Отмена" }).click();
  await reopen.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Переоткрыть");
  await closedThird.getByRole("button", { name: "Переоткрыть" }).click();
  assert.equal(await reopen.getByRole("button", { name: "Переоткрыть" }).isDisabled(), true);
  await reopen.getByLabel("Причина переоткрытия").fill("Пришёл счёт за сентябрь");
  await page.setViewportSize({ width: 390, height: 844 });
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: resolve(shots, `periods-reopen-dialog-390-${colorScheme}.png`) });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await reopen.getByRole("button", { name: "Переоткрыть" }).click();
  await reopen.waitFor({ state: "detached" });
  await yearBlock.locator("summary", { hasText: new RegExp(`^III квартал ${year} · Открыт`, "u") }).waitFor();
  await third.getByRole("button", { name: "Закрыть без подачи" }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Закрыть без подачи");
  for (const [width, height] of [[1280, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      await yearBlock.waitFor();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 0, `горизонтальная прокрутка ${overflow}px на ${width}, ${colorScheme}`);
      await page.screenshot({ path: resolve(shots, `periods-${width}-${colorScheme}.png`), fullPage: true });
    }
  }
  // K3c-3: III closed again, a purchase dated in it after the close — «После закрытия» on its quarter, at 1280 and 390.
  const again = await stand.call("periods.previewCloseQuarter", { year, quarter: 3 });
  await stand.call("periods.closeQuarter", { year, quarter: 3, confirmation: again.token });
  await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "after-close", supplier: "SYNTHTOOLS SL", category: "other",
    date: `${year}-09-15`, minor: "24200", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  await stand.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "after-close", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-AC" });
  await mount();
  const remounted = page.getByRole("region", { name: "Периоды" }).getByRole("region", { name: `${year} год` });
  await remounted.locator("summary", { hasText: new RegExp(`^III квартал ${year} · Закрыт владельцем · изменено после заморозки: \\d+`, "u") }).click();
  const afterCloseList = remounted.getByRole("list", { name: `Изменено после заморозки: III квартал ${year}` });
  for (const text of [`После закрытия III квартала ${year} — 303: Synthtools SL — база 200,00 €, IVA 42,00 €`, `После закрытия III квартала ${year} — IRPF: Synthtools SL — 200,00 €`]) {
    await afterCloseList.getByText(text, { exact: true }).waitFor();
  }
  for (const [width, height] of [[1280, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 0, `горизонтальная прокрутка ${overflow}px на ${width}, ${colorScheme}`);
      await afterCloseList.screenshot({ path: resolve(shots, `periods-after-close-${width}-${colorScheme}.png`) });
    }
  }
  // K3c-3 (review r2): the two preliminary rules by their real writers, seen on the screen with «правило предварительное».
  // (1) The month before today closed, invoiced, then closed again with more work — «перезакрытие выставленного месяца».
  const prev = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7);
  for (const row of [
    { kind: "contractVersion", id: "deal-v1", contractId: "deal", version: 1, startsOn: `${prev}-01`, source: "Синтетические условия" },
    { kind: "project", id: "proj", clientId: "client", name: "Синтетический проект" },
    { kind: "rate", id: "rate", contractId: "deal", projectId: "proj", minor: "585468", currency: "EUR", unit: "hour", source: "Синтетическая ставка",
      startsOn: `${prev}-01`, endsBefore: null },
  ]) await stand.call("registry.add", row);
  const { createTimeStore } = await import("../../src/adapters/bb/time/store.ts");
  const time = createTimeStore(stand.bb.storage.database());
  const entry = (id, startedAt) => time.insert({ id, source: "manual", sourceId: null, state: "submitted", remoteId: null,
    target: { projectId: "proj", contractId: "deal", taskId: "task", jira: null }, startedAt, seconds: 3600, comment: "" });
  entry("w1", `${prev}-12T08:00:00Z`);
  const monthPreview = await stand.call("billing.preview", { contractId: "deal", month: prev, compensations: [] });
  await stand.call("billing.close", { contractId: "deal", month: prev, compensations: [], expectedVersion: 0, expectedDigest: monthPreview.digest });
  const { randomUUID } = await import("node:crypto");
  const monthDraft = await stand.call("invoices.draftFromMonth", { requestId: randomUUID(), contractId: "deal", month: prev });
  const draftId = monthDraft.id.slice("manual:".length);
  await stand.call("invoices.updateDraft", { id: draftId, expectedRevision: 1, fields: { clientId: "client", contractId: "deal", issuedOn: today, period: prev,
    currency: "EUR", note: "", lines: monthDraft.lines.map(line => ({ kind: line.kind, description: line.description, minor: line.minor, vat: "client",
      ...line.calculation ? { calculation: line.calculation } : {} })) } });
  await stand.call("invoices.issue", { id: draftId, confirmation: (await stand.call("invoices.previewIssue", { id: draftId })).token });
  entry("w2", `${prev}-20T08:00:00Z`);
  const reclose = await stand.call("billing.preview", { contractId: "deal", month: prev, compensations: [] });
  await stand.call("billing.close", { contractId: "deal", month: prev, compensations: [], expectedVersion: 1, expectedDigest: reclose.digest });
  // (2) The business's time zone changed: an entry of 31.03 22:30 UTC (01.04 in Moscow) moves to March — a month of a filed quarter.
  entry("w-edge", `${year}-03-31T22:30:00Z`);
  await stand.call("registry.update", { kind: "business", id: "biz", name: "Синтетический предприниматель", taxId: "X1234567L",
    address: "Calle Sintética 1, 46001 València", timeZone: "UTC" });
  // K3c-3.1: the empty IV of last year closed without filing — its year is shown and the quarter can be reopened from the screen.
  const lastYearClose = await stand.call("periods.previewCloseQuarter", { year: year - 1, quarter: 4 });
  await stand.call("periods.closeQuarter", { year: year - 1, quarter: 4, confirmation: lastYearClose.token });
  await mount();
  const lastYear = page.getByRole("region", { name: "Периоды" }).getByRole("region", { name: `${year - 1} год` });
  const lastIv = lastYear.locator("details").filter({ has: page.locator("summary", { hasText: new RegExp(`^IV квартал ${year - 1} · Закрыт владельцем`, "u") }) });
  await lastIv.locator("summary").first().click();
  await lastIv.getByRole("button", { name: "Переоткрыть" }).click();
  await page.getByRole("dialog", { name: `Переоткрыть IV квартал ${year - 1}` }).waitFor();
  await page.keyboard.press("Escape");
  for (const [width, height] of [[1280, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await lastYear.screenshot({ path: resolve(shots, `periods-last-year-close-${width}.png`) });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  const yearOf = page.getByRole("region", { name: "Периоды" }).getByRole("region", { name: `${Number(prev.slice(0, 4))} год` });
  const zoneLine = page.getByRole("region", { name: "Периоды" }).getByRole("region", { name: `${year} год` })
    .getByRole("list", { name: `K3c отказал бы: ${year} год`, exact: true }).getByRole("listitem").filter({ hasText: "Смена часового пояса Europe/Moscow → UTC" });
  assert.ok((await zoneLine.textContent()).includes("путь: Решение владельца · правило предварительное"), await zoneLine.textContent());
  const prevQuarter = `${["I", "II", "III", "IV"][Math.floor((Number(prev.slice(5, 7)) - 1) / 3)]} квартал ${prev.slice(0, 4)}`;
  await yearOf.locator("summary", { hasText: new RegExp(`^${prevQuarter} · `, "u") }).first().click();
  const recloseLine = yearOf.getByRole("list", { name: `K3c отказал бы: ${prevQuarter}`, exact: true }).getByRole("listitem")
    .filter({ hasText: "уже в выставленном счёте: перезакрытие пишет версию 2" });
  assert.ok((await recloseLine.textContent()).includes("путь: Исправление счёта · правило предварительное"), await recloseLine.textContent());
  for (const [width, height] of [[1280, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await zoneLine.screenshot({ path: resolve(shots, `periods-preliminary-zone-${width}.png`) });
    await recloseLine.screenshot({ path: resolve(shots, `periods-preliminary-reclose-${width}.png`) });
  }
  // K3c-7 review: a year reopened by a build before keeps a write-off no filing holds (the state written as that build leaves
  // it) — the guard names it on the year, «Снять остатки закрытия года» shows each write-off and the figures, then takes it off.
  {
    const saved = await stand.call("irpf.saveAsset", { id: null, title: "Монитор (синтетика)", group: "information", inServiceOn: `${year}-10-05`, isNew: true,
      source: null, costMinor: "25000" });
    const assetId = saved.asset.id;
    const database = stand.bb.storage.database();
    const row = database.prepare("SELECT body FROM ledger_irpf_assets WHERE id = ?").get(assetId);
    database.prepare("UPDATE ledger_irpf_assets SET body = ? WHERE id = ?").run(JSON.stringify({ ...JSON.parse(String(row.body)), writeOff: { method: "free",
      unitLimitMinor: "30000", ruleFrom: "2015-01-01", source: "LIS ст. 12.3.e", frozenOn: `${year + 1}-01-20` } }), assetId);
    const entry = (id, key, action, label) => database.prepare("INSERT INTO ledger_period_journal (id, key, body) VALUES (?, ?, ?)").run(id, key, JSON.stringify({ id, key,
      level: "year", period: String(year), action, actor: "ledger", at: `${year}-12-01T10:00:00.000Z`, reason: null, ref: { store: "ledger_irpf_closed_years", id: String(year) }, label }));
    entry("old-close", `closed_year:${year}`, "closed_year", "Год закрыт владельцем");
    entry("old-write-off", `write_off:${assetId}`, "closed", "Списание средства «Монитор (синтетика)» зафиксировано: сразу");
    entry("old-reopen", `closed_year:${year}`, "reopened", "Год закрыт владельцем");
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await mount();
  const thisYear = page.getByRole("region", { name: "Периоды" }).getByRole("region", { name: `${year} год` });
  await thisYear.getByRole("list", { name: `Изменено после заморозки ${year} года` }).getByText(`Год ${year} переоткрыт прежней сборкой, а списание средства «Монитор (синтетика)» от 05.10.${year} осталось зафиксированным, хотя поданная 130 его дату не держит: снимите остатки закрытия года в «Периодах» — предпросмотр назовёт, как изменятся вычеты.`, { exact: true }).waitFor();
  await thisYear.getByRole("button", { name: "Снять остатки закрытия года" }).click();
  const release = page.getByRole("dialog", { name: `Снять остатки закрытия ${year} года` });
  await release.getByText("Отмены нет: повторное закрытие года заморозит списания по действующим правилам, прежнее списание не вернётся.", { exact: false }).waitFor();
  await release.getByRole("list", { name: `Снимается: ${year} год` }).getByText(`«Монитор (синтетика)» от 05.10.${year}: списание сразу 250,00 € — снимается`, { exact: true }).waitFor();
  const figuresList = await release.getByRole("list", { name: `Как изменятся числа: ${year} год` }).getByRole("listitem").allTextContents();
  assert.deepEqual(figuresList.map(text => text.split(":")[0]), [`Вычеты ${year} года`, `Вычеты ${year + 1} года`, `Расходы модели 100 за ${year}`]);
  for (const [width, height] of [[1280, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 0, `горизонтальная прокрутка ${overflow}px на ${width}, ${colorScheme}`);
      await page.screenshot({ path: resolve(shots, `periods-release-year-${width}-${colorScheme}.png`) });
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await release.getByRole("button", { name: "Снять остатки" }).click();
  await release.waitFor({ state: "detached" });
  await thisYear.getByRole("button", { name: "Снять остатки закрытия года" }).waitFor({ state: "detached" });
  // K3d (review r2 of K3c-7): the opener is gone — the focus is on the year's heading, not lost to the page.
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), "H2");
  assert.ok((await page.evaluate(() => document.activeElement?.textContent ?? "")).startsWith(`${year} год`));
  assert.equal(await thisYear.getByText(`Год ${year} переоткрыт прежней сборкой`).count(), 0);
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
