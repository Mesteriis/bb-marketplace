// «Работа и счета» on a wide pane (docs/specs/2026-12-11-ui-wide-dashboard-design.md, W3b) against the real server, on
// the native-workspace stand (variables: tests/native-workspace/README.md): every tab takes the pane's width, «Счета»,
// «Расходы и компенсации» and «Закрытие месяца» carry their neighbours in a 460 px column, the cards of «Клиенты» and
// «Договоры» and the month's blocks stand side by side. Synthetic: one client paying in euros, an invoice of
// 5 500,00 € paid on 02.12 less the bank's 10,00 €, one of 7 800,00 € not paid, a second receipt of 5 000,00 € not
// linked yet, eight November expenses of 1 340,00 € in all. LEDGER_WORK_WIDE_SHOTS saves the screenshots.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, openSection, sectionShown, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_WORK_WIDE_SHOTS;
const nb = " ";

async function seed(rpc, token) {
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const sepa = iban => ({ scheme: "sepa", iban, bic: "BBVAESMMXXX" });
  const { id: business } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current",
    currencies: ["EUR"], requisites: sepa("ES7921000813610123456789") });
  for (const row of [
    { kind: "business", id: "biz", name: "Synthetic Autónomo", taxId: "X1234567L", address: "Calle Sintética 1, 46001 València" },
    { kind: "client", id: "acme", businessId: "biz", name: "Synthetic Corp", country: "US", taxId: "US000000000", taxKind: "non_eu_business", address: "1 Synthetic Street, Austin TX" },
    { kind: "client", id: "beta", businessId: "biz", name: "Beta Synthetic SL", country: "ES", taxId: "B00000000", taxKind: "es_business", address: "Calle Falsa 2, 28001 Madrid" },
    { kind: "contract", id: "acme", clientId: "acme", reference: "Services 2026", conversion: { kind: "none" } },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { clientId: "acme", contractId: "acme", contour: "autonomo", currency: "EUR", accountId: business });
  const series = { contractId: "acme", code: "ACME", lastBefore: { year: 2026, n: 0 } };
  await call("invoices.setSeries", { ...series, confirmation: (await call("invoices.previewSeries", series)).token });
  const content = ["id,date,amount,currency,description", "r1,2026-12-02,5490.00,EUR,Synthetic Corp payment", "r2,2026-12-03,5000.00,EUR,Synthetic Corp part"].join("\n") + "\n";
  await call("accounts.applyImport", { id: business, format: "csv", content,
    confirmation: (await call("accounts.previewImport", { id: business, format: "csv", content })).token });
  const issue = async (issuedOn, minor) => {
    const draft = await call("invoices.createDraft", { requestId: crypto.randomUUID(), fields: { clientId: "acme", contractId: "acme", issuedOn, period: null,
      currency: "EUR", note: "", lines: [{ vat: "client", description: "Development", minor }] } });
    const id = draft.id.slice("manual:".length);
    return call("invoices.issue", { id, confirmation: (await call("invoices.previewIssue", { id })).token });
  };
  const paid = await issue("2026-12-01", "550000");
  await issue("2026-12-02", "780000");
  const payment = { operation: { account: business, id: "r1" }, clientId: "acme", contractId: "acme", feeMinor: "1000", allocations: [{ invoiceId: paid.id, minor: "550000" }] };
  await call("settlements.applyPayment", { requestId: crypto.randomUUID(), ...payment, confirmation: (await call("settlements.previewPayment", payment)).token });
  // 115,00 + 130,00 + … + 220,00 € = 1 340,00 €.
  for (let n = 1; n <= 8; n++) {
    const minor = String(10000 + n * 1500);
    await call("expense_save", { projectId: "_general", id: `e${n}`, supplier: `Учебный поставщик ${n}`, category: "other",
      date: `2026-11-${String(n * 3).padStart(2, "0")}`, minor, currency: "EUR", basis: `Учебная трата ${n}`, vat: { baseMinor: minor, rate: "0", vatMinor: "0" } });
  }
}

/** A neighbour's card as the owner reads it: the note, the sum and the lines. */
const card = async (scope, title) => {
  const region = scope.getByRole("region", { name: `Рядом: ${title}`, exact: true });
  await region.locator(".ledger-near-value").first().waitFor();
  return { note: await region.locator(".ledger-near-note").first().textContent(), value: await region.locator(".ledger-near-value").first().textContent(),
    rows: await region.locator(".ledger-near-rows > div").evaluateAll(rows => rows.map(row => [row.querySelector("dt").textContent, row.querySelector("dd").textContent])) };
};
/** Where two blocks stand: the second's width, the gap between them, their levels, and whether the page scrolls sideways. */
const beside = (page, first, second) => page.evaluate(([a, b]) => {
  const [left, right] = [a, b].map(selector => document.querySelector(selector).getBoundingClientRect());
  return { width: Math.round(right.width), gap: Math.round(right.left - left.right), level: Math.round(right.top - left.top),
    scroll: document.documentElement.scrollWidth <= innerWidth };
}, [first, second]);

test("«Работа и счета» на широкой панели: соседи в колонке, блоки рядом", { timeout: 240_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(rpc, token);
  await post("/owner/revoke", token);
  const { page, errors, calls } = await openLedger(t, { post, rpc, time: "2026-12-03T10:00:00Z" }, workspacePath);
  await page.setViewportSize({ width: 2560, height: 1300 });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const shot = name => shots ? page.screenshot({ path: resolve(shots, `work-wide-${name}.png`) }) : undefined;
  const chooseClient = async () => {
    const client = page.getByRole("region", { name: "Контекст расчётов" }).getByRole("combobox", { name: "Клиент", exact: true });
    if (await client.inputValue() !== "acme") await client.selectOption("acme");
  };

  // «Счета»: the year's invoices stand in the centre, the right column starts on their level and holds the opened
  // invoice's card and the two neighbours under it. The page is the pane less its gutters: 2560 − 221 − 56 px.
  await openSection(page, "Счета");
  await chooseClient();
  const settlements = body.getByRole("region", { name: "Документы и взаиморасчёты" });
  await settlements.getByRole("table", { name: "Счета договора" }).waitFor();
  assert.equal(await settlements.evaluate(node => Math.round(node.getBoundingClientRect().width)), 2283);
  await settlements.locator(".ledger-settlement-centre").getByText("Итого за 2026 год", { exact: true }).waitFor();
  assert.deepEqual(await beside(page, ".ledger-settlement-centre", ".ledger-settlement-side"), { width: 460, gap: 14, level: 0, scroll: true });
  const near = settlements.getByRole("complementary", { name: "Соседние разделы" });
  assert.deepEqual(await near.getByRole("region").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label"))),
    ["Рядом: Месяц договора", "Рядом: Расходы и компенсации"]);
  assert.deepEqual(await card(near, "Месяц договора"), { note: "Поступления · декабрь 2026", value: `5${nb}490,00${nb}€`,
    rows: [["Расходы", `0,00${nb}€`], ["Разница", `5${nb}490,00${nb}€`], ["Поступлений ждут сверки", "1"]] });
  assert.deepEqual(await card(near, "Расходы и компенсации"), { note: "Расходы · декабрь 2026", value: `0,00${nb}€`, rows: [] });
  // The neighbours stand under the card of the opened invoice, in the same column.
  assert.deepEqual(await beside(page, ".ledger-settlement-context", ".ledger-settlement-near"), { width: 460, gap: -460, level: await page.evaluate(() =>
    Math.round(document.querySelector(".ledger-settlement-context").getBoundingClientRect().height) + 14), scroll: true });
  await shot("invoices-2560");

  // What the page changes, its neighbours say at once: the second receipt linked to the open invoice makes the month's
  // receipts 10 490,00 €, and nothing waits for the bank's reconciliation.
  await settlements.getByRole("button", { name: "Привязать поступление", exact: true }).click();
  await settlements.getByRole("button", { name: "Предложить по старшим счетам", exact: true }).click();
  const share = settlements.getByLabel(/^Счёт № ACME\/2026\/2 от 02\.12\.2026/u);
  for (let attempt = 0; attempt < 50 && await share.inputValue() !== "5000,00"; attempt++) await page.waitForTimeout(100);
  await settlements.getByRole("button", { name: "Показать распределение", exact: true }).click();
  await settlements.getByRole("button", { name: "Связать поступление", exact: true }).click();
  await settlements.getByText("Поступление связано со счетами.", { exact: true }).waitFor();
  await near.getByRole("region", { name: "Рядом: Месяц договора" }).getByText(`10${nb}490,00${nb}€`, { exact: true }).first().waitFor();
  assert.deepEqual(await card(near, "Месяц договора"), { note: "Поступления · декабрь 2026", value: `10${nb}490,00${nb}€`,
    rows: [["Расходы", `0,00${nb}€`], ["Разница", `10${nb}490,00${nb}€`]] });

  // The neighbours follow the month of the context bar: November has the eight expenses and no receipts.
  await page.getByRole("button", { name: "Предыдущий месяц", exact: true }).click();
  await near.getByRole("region", { name: "Рядом: Расходы и компенсации" }).getByText(`1${nb}340,00${nb}€`, { exact: true }).waitFor();
  assert.deepEqual(await card(near, "Месяц договора"), { note: "Поступления · ноябрь 2026", value: `0,00${nb}€`,
    rows: [["Расходы", `1${nb}340,00${nb}€`], ["Разница", `−1${nb}340,00${nb}€`]] });
  assert.deepEqual(await card(near, "Расходы и компенсации"), { note: "Расходы · ноябрь 2026", value: `1${nb}340,00${nb}€`, rows: [] });
  await page.getByRole("button", { name: "Следующий месяц", exact: true }).click();

  // Review of W3b: the neighbours' read does not start the page's reads again. Left alone, the page asks nothing more.
  const quiet = async label => {
    await page.waitForTimeout(700);
    const before = calls.protected;
    await page.waitForTimeout(1500);
    assert.equal(calls.protected - before, 0, `${label}: страница перечитывает сама себя`);
  };
  await near.getByRole("region", { name: "Рядом: Месяц договора" }).getByText("Поступления · декабрь 2026", { exact: true }).waitFor();
  await quiet("Счета");

  // «Открыть» leads to the neighbour, which says the same sum.
  await near.getByRole("button", { name: "Открыть: Месяц договора", exact: true }).click();
  await sectionShown(page, "Месяц договора");
  const overview = body.locator(".ledger-overview");
  await overview.getByRole("region", { name: "Итоги месяца · EUR" }).getByText(`10${nb}490,00${nb}€`, { exact: true }).first().waitFor();
  // «Месяц договора»: the side column is 460 px, 14 px away; «Ближайшие сверки» stand beside the chart, 7 : 5.
  assert.deepEqual(await beside(page, ".ledger-overview-main", ".ledger-overview-side"), { width: 460, gap: 14, level: 0, scroll: true });
  const pair = await beside(page, ".ledger-overview-main > .ledger-bar-chart", ".ledger-overview-main > .ledger-overview-card");
  assert.deepEqual([pair.level, pair.scroll], [0, true]);
  assert.equal(await page.evaluate(() => {
    const width = selector => document.querySelector(selector).getBoundingClientRect().width;
    return (width(".ledger-overview-main > .ledger-bar-chart") / width(".ledger-overview-main > .ledger-overview-card")).toFixed(1);
  }), "1.4");
  await shot("month-2560");

  // «Клиенты»: the list is 320 px; in the card the client's money and what the client is stand side by side, equal.
  await openSection(page, "Клиенты");
  await body.getByRole("region", { name: "Клиент Synthetic Corp" }).getByRole("table", { name: "Счета клиента" }).waitFor();
  assert.equal(await body.getByRole("region", { name: "Все клиенты" }).evaluate(node => Math.round(node.getBoundingClientRect().width)), 320);
  const client = await beside(page, ".ledger-client-money", ".ledger-client-about");
  assert.deepEqual([client.gap, client.level, client.scroll], [28, 0, true]);
  assert.equal(await page.evaluate(() => Math.round(document.querySelector(".ledger-client-money").getBoundingClientRect().width)), client.width);
  // W8: the chosen contract's month and expenses stand beside the client — not «Счета», the card says the debt itself.
  const clientNear = body.getByRole("complementary", { name: "Соседние разделы" });
  assert.deepEqual(await card(clientNear, "Месяц договора"), { note: "Поступления · декабрь 2026", value: `10${nb}490,00${nb}€`,
    rows: [["Расходы", `0,00${nb}€`], ["Разница", `10${nb}490,00${nb}€`]] });
  assert.deepEqual(await clientNear.getByRole("region").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label"))),
    ["Рядом: Месяц договора", "Рядом: Расходы и компенсации"]);
  assert.deepEqual(await beside(page, ".ledger-wide-centre", ".ledger-wide-context"), { width: 460, gap: 14, level: 0, scroll: true });
  await quiet("Клиенты");
  await shot("clients-2560");

  // «Договоры»: the contract's terms and its records side by side, 5 : 7.
  await openSection(page, "Договоры");
  await body.getByRole("region", { name: "Договор Services 2026" }).getByText("Версий пока нет.", { exact: true }).waitFor();
  const contract = await beside(page, ".ledger-contract-terms", ".ledger-contract-records");
  assert.deepEqual([contract.gap, contract.level, contract.scroll], [28, 0, true]);
  assert.equal(await page.evaluate(() => {
    const width = selector => document.querySelector(selector).getBoundingClientRect().width;
    return (width(".ledger-contract-records") / width(".ledger-contract-terms")).toFixed(1);
  }), "1.4");
  // W8: «Договоры» carry all three — the debt after the second receipt, the month, the expenses.
  const contractNear = body.getByRole("complementary", { name: "Соседние разделы" });
  assert.deepEqual(await card(contractNear, "Счета"), { note: "Долг клиента по договору", value: `2${nb}800,00${nb}€`, rows: [] });
  assert.deepEqual(await contractNear.getByRole("region").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label"))),
    ["Рядом: Счета", "Рядом: Месяц договора", "Рядом: Расходы и компенсации"]);
  await quiet("Договоры");
  await shot("contracts-2560");

  // «Расходы и компенсации»: the neighbours are the month and the invoices; the debt is what «Счета» says after the
  // second receipt: 7 800,00 − 5 000,00 €, the invoice paid in part.
  await openSection(page, "Расходы и компенсации");
  const context = body.getByRole("complementary", { name: "Соседние разделы" });
  // W7: the opened expense shares the column with the neighbours — its form on top, the neighbours under it.
  const expense = body.getByRole("complementary", { name: "Выбранный расход" });
  await expense.getByText("Нажмите «Изменить» в строке расхода: здесь встанет его форма.", { exact: true }).waitFor();
  assert.deepEqual(await card(context, "Счета"), { note: "Долг клиента по договору", value: `2${nb}800,00${nb}€`, rows: [] });
  assert.deepEqual(await context.getByRole("region").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label"))),
    ["Рядом: Месяц договора", "Рядом: Счета"]);
  assert.deepEqual(await beside(page, ".ledger-detail-centre", ".ledger-detail-side"), { width: 460, gap: 14, level: 0, scroll: true });
  await quiet("Расходы и компенсации");
  await page.getByRole("button", { name: "Предыдущий месяц", exact: true }).click();
  const expenses = body.getByRole("table", { name: "Расходы за ноябрь 2026" });
  await expenses.locator("tbody tr").filter({ hasText: "Учебный поставщик 8" }).getByRole("button", { name: "Изменить", exact: true }).click();
  await expense.getByRole("region", { name: "Учебный поставщик 8 · 24.11.2026" }).getByRole("form", { name: "Изменить расход Учебный поставщик 8" }).waitFor();
  assert.deepEqual(await page.evaluate(() => {
    const [card, near] = [".ledger-detail-column", ".ledger-detail-near"].map(selector => document.querySelector(selector).getBoundingClientRect());
    return { unfolded: document.querySelectorAll(".ledger-expenses tr.ledger-table-detail").length, nearUnder: near.top >= card.bottom, sameColumn: Math.round(near.left - card.left) };
  }), { unfolded: 0, nearUnder: true, sameColumn: 0 });
  await shot("expenses-2560");
  await expense.getByRole("button", { name: "Отменить", exact: true }).click();
  await expense.getByText(/^Нажмите «Изменить»/u).waitFor();
  await page.getByRole("button", { name: "Следующий месяц", exact: true }).click();

  // «Закрытие месяца»: all three neighbours.
  await openSection(page, "Закрытие месяца");
  await context.getByRole("region", { name: "Рядом: Расходы и компенсации" }).locator(".ledger-near-value").waitFor();
  assert.deepEqual(await context.getByRole("region").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label"))),
    ["Рядом: Месяц договора", "Рядом: Счета", "Рядом: Расходы и компенсации"]);
  assert.deepEqual(await beside(page, ".ledger-wide-centre", ".ledger-wide-context"), { width: 460, gap: 14, level: 0, scroll: true });
  await quiet("Закрытие месяца");
  await shot("close-2560");

  // The border is the pane's 1500 px (a window of 1721 px beside the 221 px panel): the column stands at it and not a
  // pixel below, where the neighbours go under the page, two in a row.
  await page.setViewportSize({ width: 1721, height: 1000 });
  await page.waitForTimeout(150);
  assert.deepEqual(await beside(page, ".ledger-wide-centre", ".ledger-wide-context"), { width: 460, gap: 14, level: 0, scroll: true });
  await page.setViewportSize({ width: 1720, height: 1000 });
  await page.waitForTimeout(150);
  const under = () => page.evaluate(selector => {
    const [centre, side] = [...document.querySelector(selector).children].map(node => node.getBoundingClientRect());
    const cards = [...document.querySelectorAll(".ledger-near")].map(node => node.getBoundingClientRect());
    return { below: side.top >= centre.bottom, left: Math.round(side.left - centre.left), row: cards[1].top === cards[0].top && cards[1].left > cards[0].right,
      scroll: document.documentElement.scrollWidth <= innerWidth };
  }, ".ledger-wide");
  assert.deepEqual(await under(), { below: true, left: 0, row: true, scroll: true });
  // The same border for the cards laid out by their own width: 1444 px of the screen.
  await openSection(page, "Клиенты");
  await body.getByRole("region", { name: "Клиент Synthetic Corp" }).getByRole("table", { name: "Счета клиента" }).waitFor();
  const stacked = () => page.evaluate(() => {
    const [money, about] = [".ledger-client-money", ".ledger-client-about"].map(selector => getComputedStyle(document.querySelector(selector)).display);
    return [money, about];
  });
  assert.deepEqual(await stacked(), ["contents", "contents"]);
  // W8: beside the neighbours' column the screen has its own 1444 px from a window of 2195 px (1444 + 474 + 56 + 221).
  await page.setViewportSize({ width: 2194, height: 1000 });
  await page.waitForTimeout(150);
  assert.deepEqual(await stacked(), ["contents", "contents"]);
  await page.setViewportSize({ width: 2195, height: 1000 });
  await page.waitForTimeout(150);
  assert.deepEqual(await stacked(), ["grid", "grid"]);
  assert.equal((await beside(page, ".ledger-client-money", ".ledger-client-about")).level, 0);
  // And for «Месяц договора» (review of W3b: the border is the screen's own width, the same pane for every tab).
  await openSection(page, "Месяц договора");
  await overview.locator(".ledger-overview-side").waitFor();
  const sideWidth = () => page.evaluate(() => Math.round(document.querySelector(".ledger-overview-side").getBoundingClientRect().width));
  assert.equal(await sideWidth(), 460);
  await page.setViewportSize({ width: 1720, height: 1000 });
  await page.waitForTimeout(150);
  assert.equal(await sideWidth(), 300);

  // 1440 px: «Счета» has no column; the neighbours stand under the settlements, two in a row.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openSection(page, "Счета");
  await settlements.getByRole("table", { name: "Счета договора" }).waitFor();
  await near.getByRole("region", { name: "Рядом: Расходы и компенсации" }).locator(".ledger-near-value").waitFor();
  assert.equal(await settlements.getByRole("complementary", { name: "Выбранный счёт" }).count(), 0);
  assert.deepEqual(await page.evaluate(() => {
    const [centre, side] = [".ledger-settlement-centre", ".ledger-settlement-side"].map(selector => document.querySelector(selector).getBoundingClientRect());
    const cards = [...document.querySelectorAll(".ledger-near")].map(node => node.getBoundingClientRect());
    return { below: side.top >= centre.bottom, left: Math.round(side.left - centre.left), row: cards[1].top === cards[0].top && cards[1].left > cards[0].right,
      scroll: document.documentElement.scrollWidth <= innerWidth };
  }), { below: true, left: 0, row: true, scroll: true });
  await shot("invoices-1440");
  // 390 px: one column, nothing sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  assert.deepEqual(await page.evaluate(() => {
    const cards = [...document.querySelectorAll(".ledger-near")].map(node => node.getBoundingClientRect());
    return { column: cards[1].top >= cards[0].bottom, scroll: document.documentElement.scrollWidth <= innerWidth };
  }), { column: true, scroll: true });
  assert.deepEqual(errors, []);
});
