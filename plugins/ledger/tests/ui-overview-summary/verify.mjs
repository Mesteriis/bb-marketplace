// The summary on top of «Обзор» against the real server, on the native-workspace stand (variables:
// tests/native-workspace/README.md): four figures of the chosen region, the forecast with its horizon, the accounts and
// the goal; the region switch, the way to a figure's source, the widths and the text scale.
// The seed and the clock are those of tests/ui-cashflow/verify.mjs, whose literals the envelopes were proven on.
// LEDGER_SUMMARY_SHOTS saves the screenshots at 1440, 1163 and 390 px in both themes.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_SUMMARY_SHOTS;
const nb = " ";
const scale = new Set([11, 12, 13, 15, 20, 22, 27, 33]);
const ruBank = { scheme: "ru", account: "40702810700000004321", bik: "044525999", correspondentAccount: "30101810600000000999",
  inn: "7700000000", kpp: "770001001", bankName: "АО «Синтетический банк»" };
/** Minor units as the screen writes money; apart from the screen's own formatter. */
const money = (minor, sign) => {
  const digits = String(minor).replace("-", "").padStart(3, "0");
  return `${String(minor).startsWith("-") ? "−" : ""}${digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/gu, nb)},${digits.slice(-2)}${nb}${sign}`;
};

async function seed(bb, rpc, token) {
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const { id: business } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX" } });
  const { id: personal } = await call("accounts.create", { bank: "Revolut", holder: "Synthetic Holder", country: "ES", purpose: "personal",
    kind: "current", currencies: ["EUR", "USD"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  const { id: current } = await call("accounts.create", { bank: "Т-Банк", holder: "Синтетический Держатель", country: "RU",
    purpose: "personal", kind: "current", currencies: ["RUB"], requisites: ruBank });
  const { id: card } = await call("accounts.create", { bank: "Т-Банк Кредитка", holder: "Синтетический Держатель", country: "RU",
    purpose: "personal", kind: "credit", currencies: ["RUB"], requisites: { ...ruBank, account: "40817810400000001234" },
    credit: { contractNumber: "0000-01", limitMinor: "10000000", topUp: { account: ruBank.account, purpose: "Пополнение по договору 0000-01" } } });
  const csv = async (id, lines) => {
    const content = ["id,date,amount,currency,description", ...lines].join("\n") + "\n";
    const preview = await call("accounts.previewImport", { id, format: "csv", content });
    await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  };
  await csv(business, ["inc1,2026-08-10,15116.90,EUR,Synthetic Client invoice 1",
    "tax1,2026-10-20,-2817.85,EUR,Pago de impuestos · Nrc. 0000AAAA1111 · NRC. 0000AAAA1111"]);
  // Receipts of three months on each side: without them the forecast has nothing to count from.
  await csv(personal, ["n1,2026-09-07,-9.99,EUR,NETFLIX.COM", "n2,2026-10-07,-9.99,EUR,NETFLIX.COM", "n3,2026-11-07,-9.99,EUR,NETFLIX.COM",
    "i9,2026-09-25,2000.00,EUR,Transferencia cliente Síntesis", "i10,2026-10-25,2000.00,EUR,Transferencia cliente Síntesis",
    "i11,2026-11-25,2000.00,EUR,Transferencia cliente Síntesis"]);
  await csv(current, ["r1,2026-09-15,-299.00,RUB,Синтетический Кинотеатр", "r2,2026-10-15,-299.00,RUB,Синтетический Кинотеатр",
    "r3,2026-11-15,-299.00,RUB,Синтетический Кинотеатр", "s9,2026-09-05,100000.00,RUB,Зарплата Синтетика",
    "s10,2026-10-05,100000.00,RUB,Зарплата Синтетика", "s11,2026-11-05,100000.00,RUB,Зарплата Синтетика"]);
  const db = bb.storage.database();
  db.prepare(`INSERT INTO ledger_bank_payments (account, id, archive, year, number, net_minor, fee_minor, token, receipt)
    VALUES (?, 'inc1', 'synthetic', 2026, 1, '1511690', '0', ?, 'Синтетика')`).run(business, "0".repeat(64));
  const balance = db.prepare("INSERT INTO ledger_account_balances (account, currency, product, on_date, minor) VALUES (?, ?, ?, ?, ?)");
  balance.run(business, "EUR", "main", "2026-12-02", "300000");
  balance.run(personal, "EUR", "main", "2026-11-20", "700000");
  balance.run(personal, "USD", "main", "2026-12-02", "50000");
  balance.run(current, "RUB", "main", "2026-12-02", "9000000");
  balance.run(card, "RUB", "card", "2026-12-02", "-3000000");
  // A goal of Spain: 1 500 € of 6 000 € saved — a quarter.
  await call("goals.save", { id: "car", title: "Машина", kind: "target", region: "ES", targetMinor: "600000", cushionMonths: null,
    deadline: "2027-06-30", account: business, contributionMinor: null });
  await call("goals.allocate", { account: business, rows: [{ goal: "car", minor: "150000" }] });
  return call("forecast.view", {});
}

test("сводка «Обзора»: четыре цифры региона, прогноз с горизонтом, счета и цель, ширины и переход к источнику", { timeout: 180_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { bb, post, rpc, unlock } = await setup(t);
  const token = await unlock();
  const forecast = await seed(bb, rpc, token);
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-03T10:00:00Z" }, workspacePath);
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const summary = body.getByRole("region", { name: "Сводка денег" });
  await summary.locator(".ledger-summary-value").first().waitFor();
  const figures = () => summary.locator(".ledger-summary-figure").evaluateAll(cards => cards.map(card =>
    [card.querySelector(".ledger-summary-label").textContent, card.querySelector(".ledger-summary-value").textContent]));
  const marks = () => summary.locator(".ledger-line-mark").count();
  const end = (region, months) => forecast[region].base.rows[months - 1].endMinor;
  // The seed gives the forecast its receipts: every month of the year ahead is counted on both sides.
  for (const region of ["ES", "RU"]) assert.ok(forecast[region].base.rows.every(row => /^-?\d+$/u.test(row.endMinor ?? "")), `прогноз ${region} посчитан`);

  // The summary stands above the former content of «Обзор».
  assert.ok((await summary.boundingBox()).y < (await body.getByRole("region", { name: "Испания · EUR" }).boundingBox()).y, "сводка выше кешфлоу");
  // Spain first. «Соцстрах» has no data, so the reserves have no sum and the first figure no composition bar.
  assert.deepEqual(await summary.getByRole("radiogroup", { name: "Регион" }).getByRole("radio", { checked: true }).allTextContents(), ["Испания"]);
  assert.deepEqual(await figures(), [["Свободно сейчас", `7${nb}117,80${nb}€`], ["На счетах", `10${nb}000,00${nb}€`],
    ["Ожидается по счетам", `0,00${nb}€`], ["Резервы и обязательства", "нет данных"]]);
  await summary.getByText("нет данных: Соцстрах", { exact: true }).waitFor();
  // «Соцстрах» is not subtracted from the free sum: the figure says so and is not green (review of A1, finding 1).
  const free = summary.locator('[data-figure="free"]');
  assert.equal(await free.getAttribute("data-tone"), "neutral");
  await free.getByText("Не вычтено (нет данных): Соцстрах", { exact: true }).waitFor();
  assert.equal(await summary.locator(".ledger-summary-parts").count(), 0);
  // The accounts with their days, the goal a quarter full.
  const accounts = summary.getByRole("region", { name: "Счета и накопления" });
  // The dollars of a Spanish account stand in their own line, not converted.
  assert.deepEqual((await accounts.locator(".ledger-summary-accounts > li > strong").allTextContents()).sort(),
    [`3${nb}000,00${nb}€`, `500,00${nb}$`, `7${nb}000,00${nb}€`]);
  await accounts.getByText("устарел: на 20.11.2026", { exact: true }).waitFor();
  const bar = accounts.getByRole("progressbar", { name: "Машина" });
  assert.equal(await bar.getAttribute("aria-valuenow"), "25");
  await accounts.getByText(`1${nb}500,00${nb}€ из 6${nb}000,00${nb}€`, { exact: true }).waitFor();

  // The forecast: the quarter by default — today and three months; the figure is the end of the last month.
  const card = summary.getByRole("region", { name: "Прогноз остатка" });
  const horizon = card.getByRole("radiogroup", { name: "Горизонт прогноза" });
  assert.deepEqual(await horizon.getByRole("radio", { checked: true }).allTextContents(), ["Квартал"]);
  assert.equal(await marks(), 4);
  assert.equal(await card.locator(".ledger-summary-forecast-figure").textContent(), money(end("ES", 3), "€"));
  await horizon.getByRole("radio", { name: "Год" }).click();
  assert.equal(await marks(), 13);
  assert.equal(await card.locator(".ledger-summary-forecast-figure").textContent(), money(end("ES", 12), "€"));
  await horizon.getByRole("radio", { name: "Месяц" }).click();
  assert.equal(await marks(), 2);
  assert.equal(await card.locator(".ledger-summary-forecast-figure").textContent(), money(end("ES", 1), "€"));

  for (const [width, theme] of [[1440, "light"], [1440, "dark"], [1163, "light"], [390, "light"], [390, "dark"]]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `горизонтальная прокрутка · ${width}`);
    const layout = await summary.evaluate(root => {
      const cards = [...root.querySelectorAll(".ledger-summary-figure")].map(node => node.getBoundingClientRect());
      const sizes = [...root.querySelectorAll("*")].filter(node => [...node.childNodes].some(child =>
        child.nodeType === 3 && child.textContent.trim()) && node.getClientRects().length).map(node => parseFloat(getComputedStyle(node).fontSize));
      const clipped = [...root.querySelectorAll(".ledger-summary-value, .ledger-summary-forecast-figure")]
        .filter(node => node.scrollWidth > node.clientWidth + 1).length;
      const controls = [...root.querySelectorAll("button")].map(node => node.getBoundingClientRect().height);
      const lower = [...root.querySelectorAll(".ledger-summary-card")].map(node => node.getBoundingClientRect());
      const ratio = (a, b) => Math.round(a / b * 100) / 100;
      return { row: cards.every(card => Math.abs(card.top - cards[0].top) < 1), first: cards[0].width > cards[1].width,
        grid: [ratio(cards[0].width, cards[1].width), Math.round(cards[1].left - cards[0].right), ratio(lower[0].width, lower[1].width), Math.round(lower[1].left - lower[0].right)],
        sizes: [...new Set(sizes)], clipped, tallest: Math.max(...controls) };
    });
    if (width >= 1163) assert.deepEqual([layout.row, layout.first], [true, true], `четыре цифры в ряд, первая шире · ${width}`);
    // The prototype's grids: the first figure 1.48 of another, the forecast 1.9 of the card beside it, 14 px between.
    if (width === 1440) assert.deepEqual(layout.grid, [1.48, 14, 1.9, 14], "сетка прототипа · 1440");
    if (width === 390) assert.equal(layout.row, false, "цифры друг под другом · 390");
    assert.ok(layout.sizes.every(size => scale.has(size)), `шкала текста ${layout.sizes} · ${width} ${theme}`);
    assert.equal(layout.clipped, 0, `обрезанные суммы · ${width}`);
    if (width >= 1163) assert.ok(layout.tallest <= 30, `элементы управления не выше 30 px: ${layout.tallest}`);
    if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `summary-${width}-${theme}.png`) });
    console.log(`PASS ${width} ${theme}: в ряд ${layout.row}, кегли ${layout.sizes.sort((a, b) => a - b).join("/")}`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));

  // Russia: every sum in rubles; invoices are not counted there; the card's debt keeps its minus; no goal.
  // By the keyboard: the arrow moves the choice, the figures follow, the focus stays on the switch.
  await summary.getByRole("radiogroup", { name: "Регион" }).getByRole("radio", { name: "Испания" }).focus();
  await page.keyboard.press("ArrowRight");
  assert.deepEqual(await page.evaluate(() => [document.activeElement.getAttribute("role"), document.activeElement.textContent,
    document.activeElement.getAttribute("aria-checked")]), ["radio", "Россия", "true"]);
  assert.deepEqual(await figures(), [["Свободно сейчас", `59${nb}701,00${nb}₽`], ["На счетах", `60${nb}000,00${nb}₽`],
    ["Ожидается по счетам", "—"], ["Резервы и обязательства", `299,00${nb}₽`]]);
  await summary.getByText("Счета клиентов учитываются в Испании.", { exact: true }).waitFor();
  assert.equal(await summary.locator(".ledger-summary-parts").count(), 1);
  // Every reserve of Russia is known: the free sum is whole and green.
  assert.equal(await free.getAttribute("data-tone"), "success");
  await accounts.getByText(`−30${nb}000,00${nb}₽`, { exact: true }).waitFor();
  assert.equal(await accounts.getByRole("progressbar").count(), 0);
  assert.equal(await card.locator(".ledger-summary-forecast-figure").textContent(), money(end("RU", 1), "₽"));
  assert.equal(await summary.getByText("€", { exact: false }).count(), 0, "в сводке России нет евро");

  // A figure leads to its source.
  await summary.getByRole("button", { name: "К счетам" }).click();
  await sectionShown(page, "Банковские счета");
  assert.deepEqual(errors, []);
});

// Review Focus of the plan: a new Ledger without a single account.
test("сводка без счетов: «нет данных» вместо нулей, графику нечего рисовать, ошибок нет", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { post, rpc } = await setup(t);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-03T10:00:00Z" }, workspacePath);
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const summary = page.locator("#body").getByRole("region", { name: "Сводка денег" });
  await summary.locator(".ledger-summary-value").first().waitFor();
  for (const region of ["Испания", "Россия"]) {
    await summary.getByRole("radio", { name: region }).click();
    // Spain's reserves wait for the taxes and the quota; Russia's are its subscriptions, and none is a known zero.
    assert.deepEqual(await summary.locator(".ledger-summary-value").allTextContents(), region === "Испания"
      ? ["нет данных", "нет данных", `0,00${nb}€`, "нет данных"] : ["нет данных", "нет данных", "—", `0,00${nb}₽`], region);
    assert.equal(await summary.locator(".ledger-summary-forecast-figure").textContent(), "нет данных");
    await summary.getByText("Прогнозу не от чего считать: нет остатка на счетах.", { exact: true }).waitFor();
    await summary.getByText("Счетов в этом регионе нет.", { exact: true }).waitFor();
    assert.equal(await summary.locator("svg, [role=progressbar], .ledger-summary-parts").count(), 0);
  }
  assert.deepEqual(errors, []);
});
