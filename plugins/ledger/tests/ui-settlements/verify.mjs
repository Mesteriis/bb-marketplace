// «Документы и взаиморасчёты» in a real browser over the plugin's own server (fake BB host, synthetic data): a manual
// invoice from the form, its issue through the preview (the owner marked the client «Канары»: the preview says the
// decision and its ground before the issue), one receipt over two invoices with an advance, the void of a
// paid invoice refused and the register check; then the same screen at a narrow width.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { settlementStand } from "../settlements/fixture.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
// Screenshots stay out of the repository.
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
const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "3000.00" }]);
const earlier = await stand.issue("2026-11-30", [{ description: "Работы, ноябрь", minor: "100000" }]);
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
  const label = name => page.getByLabel(name, { exact: true });

  await page.getByText("Регистр сверен с документами: движений 1.", { exact: true }).waitFor();
  await page.getByRole("definition").getByText("1 000,00 €", { exact: true }).waitFor();

  // Tax audit C, item 7: the owner marks the client, a business in Las Palmas, «Канары»; the invoice goes without IVA.
  await stand.call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент", country: "ES",
    taxId: "B00000000", taxKind: "es_business", address: "Calle Triana 1, 35002 Las Palmas de Gran Canaria" });
  await stand.call("spainTax.setClientTerritory", { clientId: "client", territory: "canarias" });

  // A manual invoice on any amount: two lines, saved as a draft, issued through the preview.
  await button("Новый счёт").click();
  await page.getByText("будет присвоен при выпуске", { exact: true }).waitFor();
  await label("Дата выпуска").fill("04.12.2026");
  await label("Описание строки 1").fill("Консультации, декабрь");
  await label("Сумма").fill("2 000,00");
  await button("Добавить строку").click();
  await label("Описание строки 2").fill("Командировка");
  await page.getByLabel("Сумма", { exact: true }).nth(1).fill("500");
  await button("Сохранить черновик").click();
  await page.getByText("Черновик счёта сохранён: проверьте его и выпустите.", { exact: true }).waitFor();
  const table = page.getByRole("table", { name: "Счета договора" });
  await table.getByRole("row").filter({ hasText: "Черновик" }).waitFor();
  await button("Карточка черновика от 04.12.2026").click();
  await page.getByText("Черновик не проведён: движений нет.", { exact: true }).waitFor();
  await button("Выпустить счёт").click();
  const issue = page.getByRole("dialog", { name: "Выпустить счёт?" });
  await issue.getByText("Без испанского IVA: получатель на Канарах, ст. 69.Uno.1º LIVA.", { exact: true }).waitFor();
  assert.equal(await issue.getByRole("button", { name: "Выпустить", exact: true }).isDisabled(), true);
  await issue.getByLabel("Выпустить с учётом предупреждений").check();
  await page.screenshot({ path: resolve(shots, "settlements-issue-territory.png") });
  await issue.getByText(/04\.12\.2026 · 2 500,00 €/u).waitFor();
  await issue.getByRole("button", { name: "Выпустить", exact: true }).click();
  await page.getByText("Счёт выпущен с номером серии договора и проведён.", { exact: true }).waitFor();
  // K1b: Ledger gave the next number of the contract's series.
  await page.getByText(/^Серия счетов: DEAL · следующий номер DEAL\/2026\/3 · код и последний номер до Ledger — в карточке договора/u).waitFor();
  await page.getByRole("definition").getByText("3 500,00 €", { exact: true }).waitFor();

  // One receipt of 3 000,00 € over both invoices, oldest first; the edited second share leaves an advance.
  await button("Привязать поступление").click();
  await button("Предложить по старшим счетам").click();
  const share = page.getByLabel(/^Счёт № DEAL\/2026\/2 от 04\.12\.2026/u);
  for (let attempt = 0; attempt < 50 && await share.inputValue() !== "2000,00"; attempt++) await page.waitForTimeout(100);
  assert.equal(await share.inputValue(), "2000,00");
  assert.equal(await page.getByLabel(/^Счёт № DEAL\/2026\/1 от 30\.11\.2026/u).inputValue(), "1000,00");
  await share.fill("1500");
  await button("Показать распределение").click();
  const preview = page.getByRole("status", { name: "Предпросмотр распределения" });
  await preview.getByText("Аванс клиента: 500,00 € — можно зачесть в следующий счёт.", { exact: true }).waitFor();
  await button("Связать поступление").click();
  await page.getByText("Поступление связано со счетами.", { exact: true }).waitFor();
  // 3 500,00 € invoiced, 3 000,00 € received: 1 000,00 € still open on № 101 less the 500,00 € advance not set off yet.
  await page.getByRole("definition").getByText("500,00\u00a0€", { exact: true }).waitFor();
  await page.getByText("учтён аванс 500,00\u00a0€, ещё не зачтённый в счёт", { exact: true }).waitFor();
  const moves = page.getByRole("table", { name: "Движения взаиморасчётов" });
  assert.deepEqual(await moves.locator("tbody tr").evaluateAll(rows => rows.map(row => [...row.cells].slice(0, 4).map(cell => cell.textContent))), [
    ["30.11.2026", "Счёт выпущен", "Счёт № DEAL/2026/1", "1 000,00 €"],
    ["04.12.2026", "Счёт выпущен", "Счёт № DEAL/2026/2", "2 500,00 €"],
    ["10.12.2026", "Оплата", "Счёт № DEAL/2026/1", "−1 000,00 €"],
    ["10.12.2026", "Оплата", "Счёт № DEAL/2026/2", "−1 500,00 €"],
    ["10.12.2026", "Аванс", "Аванс", "−500,00 €"],
  ]);
  // The period filter and the way to the document.
  await label("С").fill("01.12.2026");
  assert.equal(await moves.locator("tbody tr").count(), 4);
  await moves.getByRole("button", { name: "К документу: Счёт № DEAL/2026/2" }).first().click();
  await table.getByText("Консультации, декабрь", { exact: true }).waitFor();
  // Documents at the invoice: the payment's receipt written by itself, an act made from the card.
  const documents = table.getByRole("list", { name: "Документы при счёте" });
  await documents.getByText("DEAL/2026/2/1 · Квитанция об оплате", { exact: true }).waitFor();
  await table.getByRole("button", { name: "Акт выполненных работ", exact: true }).click();
  // A document with a number is made through its preview: the number, the date, the content, then «Создать».
  await page.getByRole("dialog", { name: "Создать акт выполненных работ № DEAL/2026/2/2?" }).getByRole("button", { name: "Создать", exact: true }).click();
  await page.getByText("Акт выполненных работ DEAL/2026/2/2 создан.", { exact: true }).waitFor();
  await table.getByRole("list", { name: "Документы при счёте" }).getByText("DEAL/2026/2/2 · Акт выполненных работ", { exact: true }).waitFor();
  await table.getByText("Зачесть аванс", { exact: true }).waitFor();

  // A paid invoice is not voided while its payment stands.
  await button("Аннулировать").click();
  const voiding = page.getByRole("dialog", { name: "Аннулировать счёт № DEAL/2026/2?" });
  await voiding.getByLabel("Причина", { exact: true }).fill("Ошибка в реквизитах");
  await voiding.getByRole("button", { name: "Аннулировать", exact: true }).click();
  await page.getByText("Счёт оплачен: сначала отвяжите оплату.", { exact: true }).waitFor();
  await voiding.getByRole("button", { name: "Отмена", exact: true }).click();
  await page.getByText("Регистр сверен с документами: движений 5.", { exact: true }).waitFor();
  await page.screenshot({ path: resolve(shots, "settlements-desktop.png"), fullPage: true });
  // The payment unlinked from the card (K1 audit): the reason, the reversals shown, then the confirmation; from the keyboard.
  await table.getByRole("button", { name: "Отвязать оплату от 10.12.2026", exact: true }).focus();
  await page.keyboard.press("Enter");
  const unlinking = page.getByRole("dialog", { name: "Отвязать оплату от 10.12.2026?" });
  await unlinking.getByLabel("Причина", { exact: true }).fill("Платёж по другому договору");
  await unlinking.getByRole("button", { name: "Показать сторно", exact: true }).click();
  await unlinking.getByRole("list", { name: "Сторно отвязки" }).waitFor();
  await unlinking.getByRole("button", { name: "Отвязать", exact: true }).click();
  await page.getByText("Оплата отвязана: доли сторнированы, поступление можно распределить заново.", { exact: true }).waitFor();
  await table.getByRole("list", { name: "Документы при счёте" }).getByText(/оплата отвязана/u).first().waitFor();

  // A domestic line asks for its IVA rate.
  await button("Новый счёт").click();
  await page.getByLabel("IVA", { exact: true }).selectOption("domestic");
  await page.getByLabel("Ставка IVA", { exact: true }).selectOption("10");
  await button("Отменить").click();

  // A discrepancy: the screen says so and offers the correction «было → станет», confirmed by the owner.
  stand.bb.storage.database().exec(`INSERT INTO ledger_settlement_moves VALUES ('stray', 'client', 'deal', 'EUR', '2026-12-01', 'invoice',
    NULL, 'stray', '100', NULL, 'x', 'stray')`);
  await page.evaluate(() => document.getElementById("root")?.remove());
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<div id="root"></div>'));
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  await page.getByText(/^Расхождение регистра и документов: документ больше не даёт движений: 1\./u).waitFor();
  await button("Провести исправление").click();
  const repair = page.getByRole("dialog", { name: "Провести исправление регистра?" });
  await repair.getByRole("list", { name: "Было → станет" }).getByText(/^Сторнировать: Счёт выпущен/u).waitFor();
  await repair.getByRole("button", { name: "Провести: движений 1", exact: true }).click();
  await page.getByText("Регистр исправлен: записано движений 1, прежние сохранены.", { exact: true }).waitFor();
  // 5 moves, 3 reversals of the unlinked payment, the stray one and its reversal.
  await page.getByText("Регистр сверен с документами: движений 10.", { exact: true }).waitFor();

  // The wide dashboard (docs/specs/2026-12-11-ui-wide-dashboard-design.md, W3a). At 1280 the card unfolds in the table
  // and there is no column. On a wide page — 1800 px here, 1768 px of the screen — the opened invoice's card stands in a
  // 460 px column 14 px from the centre and on its level, the row is marked and the table does not unfold.
  const invoiceTable = page.getByRole("table", { name: "Счета договора" });
  const column = page.getByRole("complementary", { name: "Выбранный счёт" });
  await button("Карточка счёта № DEAL/2026/2").click();
  await invoiceTable.locator("tr.ledger-table-detail").waitFor();
  assert.equal(await column.count(), 0, "1280: карточка в таблице, колонки нет");
  await page.setViewportSize({ width: 1800, height: 1000 });
  const inspector = column.getByRole("region", { name: "Карточка выбранного счёта" });
  await inspector.getByRole("heading", { name: "Счёт № DEAL/2026/2" }).waitFor();
  assert.equal(await invoiceTable.locator("tr.ledger-table-detail").count(), 0, "1800: таблица не раскрыта");
  const widePlace = () => page.locator(".ledger-settlements").evaluate(root => {
    const box = selector => root.querySelector(selector).getBoundingClientRect();
    const [centre, side] = [".ledger-settlement-centre", ".ledger-settlement-context"].map(box);
    const [invoices, moves] = [...root.querySelectorAll(".ledger-settlement-tables > div")].map(node => node.getBoundingClientRect());
    return { side: Math.round(side.width), gap: Math.round(side.left - centre.right), level: Math.round(side.top - centre.top),
      marked: [...root.querySelectorAll(".ledger-settlement-tables > div:first-child tbody tr")].filter(row => getComputedStyle(row).boxShadow !== "none")
        .map(row => row.cells[0].textContent),
      tablesBeside: moves.left >= invoices.right, scroll: document.documentElement.scrollWidth <= innerWidth };
  });
  assert.deepEqual(await widePlace(), { side: 460, gap: 14, level: 0, marked: ["DEAL/2026/2"], tablesBeside: false, scroll: true });
  // The card is whole there: the sum, the rest and the state above its lines, and its own actions.
  assert.deepEqual(await inspector.locator(".ledger-settlement-pair dt").allTextContents(), ["Сумма", "Остаток", "Состояние"]);
  assert.equal(await inspector.locator("header").getAttribute("aria-live"), "polite", "чья карточка открыта — произносится");
  assert.equal((await inspector.locator(".ledger-settlement-pair dd").first().textContent()).replace(/\s/gu, " "), "2 500,00 €");
  await inspector.getByRole("button", { name: "Печать счёта", exact: true }).waitFor();
  await inspector.getByRole("list", { name: "Движения счёта" }).waitFor();
  await page.screenshot({ path: resolve(shots, "settlements-wide.png") });
  // From 1900 px of the screen the two tables stand side by side.
  await page.setViewportSize({ width: 2560, height: 1200 });
  await page.waitForTimeout(150);
  assert.deepEqual(await widePlace(), { side: 460, gap: 14, level: 0, marked: ["DEAL/2026/2"], tablesBeside: true, scroll: true });
  await page.screenshot({ path: resolve(shots, "settlements-wide-2560.png") });
  // Review of W3a: the column is never higher than the pane and scrolls by itself, so the card's last action is reached
  // wherever the page stands: in a pane 300 px high the column is 284 px (the pane less 16 px), its card is longer, and
  // «Аннулировать» comes into view whole.
  await page.setViewportSize({ width: 1800, height: 300 });
  await page.waitForTimeout(150);
  // W3b: the column is the card with the neighbours under it (none on this stand); it is what sticks and scrolls.
  assert.deepEqual(await page.locator(".ledger-settlement-side").evaluate(node => [Math.round(node.getBoundingClientRect().height), node.scrollHeight > node.clientHeight]), [284, true]);
  await inspector.getByRole("button", { name: "Аннулировать", exact: true }).scrollIntoViewIfNeeded();
  assert.deepEqual(await inspector.getByRole("button", { name: "Аннулировать", exact: true }).evaluate(node => {
    const box = node.getBoundingClientRect();
    return [box.top >= 0, Math.round(box.bottom) <= innerHeight];
  }), [true, true]);
  await page.setViewportSize({ width: 2560, height: 1200 });
  await page.waitForTimeout(150);
  // «Закрыть» empties the column and unmarks the row; back at 1280 the column is gone.
  await inspector.getByRole("button", { name: "Закрыть" }).click();
  await inspector.getByRole("heading", { name: "Счёт договора" }).waitFor();
  assert.deepEqual((await widePlace()).marked, []);
  await page.setViewportSize({ width: 1280, height: 900 });
  await column.waitFor({ state: "detached" });

  // Narrow pane: nothing runs off to the side.
  await page.setViewportSize({ width: 390, height: 844 });
  await button("Новый счёт").click();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `горизонтальная прокрутка ${overflow}px`);
  await page.screenshot({ path: resolve(shots, "settlements-mobile.png"), fullPage: true });
  assert.deepEqual(errors, []);
  assert.ok(earlier.id.startsWith("manual:"));
  console.log("ui-settlements: ok");
} catch (error) {
  const page = browser.contexts()[0]?.pages()[0];
  if (page) {
    await page.screenshot({ path: resolve(shots, "settlements-failure.png"), fullPage: true });
    console.error("Видимые ошибки:", await page.locator("[role=alert], .ledger-feedback").allTextContents());
  }
  throw error;
} finally {
  await browser.close();
  for (const fn of cleanup.reverse()) await fn();
}
