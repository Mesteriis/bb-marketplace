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
import { cbrHistoryDdl, cbrHistoryRunsTable, cbrHistoryTable } from "../../src/adapters/bb/russia-tax/cbr-history.ts";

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
  // The Bank of Russia's rate of the day, as the history keeps it: 100 ₽ for 1 €, so «Все» is counted by hand.
  db.exec(cbrHistoryDdl);
  db.prepare(`INSERT INTO ${cbrHistoryTable} (date, body) VALUES (?, ?)`).run("2026-12-03", JSON.stringify({ date: "2026-12-03", value: "100.0000", nominal: 1,
    source: "https://www.cbr.ru/scripts/XML_dynamic.asp?date_req1=01/01/2026&date_req2=03/12/2026&VAL_NM_RQ=R01239", receivedAt: "2026-12-03T08:00:00.000Z" }));
  db.prepare(`INSERT INTO ${cbrHistoryRunsTable} (id, body) VALUES ('seed', ?)`).run(JSON.stringify({ id: "seed", trigger: "auto", day: "2026-12-03",
    until: "2026-12-03", startedAt: "2026-12-03T08:00:00.000Z", finishedAt: "2026-12-03T08:00:05.000Z", received: 1, left: 0, error: null,
    coverage: { from: "2021-12-03", through: "2026-12-03" } }));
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

  // The widths and both themes, in «Все» and in a region: the same grid, the text scale, no clipped sum.
  async function widths(mode) {
    for (const [width, theme] of [[1440, "light"], [1440, "dark"], [1163, "light"], [390, "light"], [390, "dark"]]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
      await page.waitForTimeout(150);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `горизонтальная прокрутка · ${mode} ${width}`);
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
      if (width >= 1163) assert.deepEqual([layout.row, layout.first], [true, true], `четыре цифры в ряд, первая шире · ${mode} ${width}`);
      // The prototype's grids: the first figure 1.48 of another, the forecast 1.9 of the card beside it, 14 px between.
      if (width === 1440) assert.deepEqual(layout.grid, [1.48, 14, 1.9, 14], "сетка прототипа · 1440");
      if (width === 390) assert.equal(layout.row, false, "цифры друг под другом · 390");
      assert.ok(layout.sizes.every(size => scale.has(size)), `шкала текста ${layout.sizes} · ${mode} ${width} ${theme}`);
      assert.equal(layout.clipped, 0, `обрезанные суммы · ${mode} ${width}`);
      if (width >= 1163) assert.ok(layout.tallest <= 30, `элементы управления не выше 30 px: ${layout.tallest}`);
      if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `summary-${mode}-${width}-${theme}.png`) });
      console.log(`PASS ${mode} ${width} ${theme}: в ряд ${layout.row}, кегли ${layout.sizes.sort((a, b) => a - b).join("/")}`);
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
  }

  // «Все» at opening: one sum in euros «в эквиваленте» at 100 ₽ for 1 € — 7 117,80 € + 59 701,00 ₽ = 7 714,81 €,
  // 10 000,00 € + 60 000,00 ₽ = 10 600,00 €. Invoices are Spain's; «Соцстрах» has no data, so the reserves have no sum.
  const regionSwitch = summary.getByRole("radiogroup", { name: "Регион" });
  assert.deepEqual(await regionSwitch.getByRole("radio").allTextContents(), ["Все", "Испания", "Россия"]);
  assert.deepEqual(await regionSwitch.getByRole("radio", { checked: true }).allTextContents(), ["Все"]);
  assert.deepEqual(await figures(), [["Свободно сейчас", `7${nb}714,81${nb}€`], ["На счетах", `10${nb}600,00${nb}€`],
    ["Ожидается по счетам", `0,00${nb}€`], ["Резервы и обязательства", "нет данных"]]);
  await summary.getByText(`Рубли пересчитаны в евро по курсу ЦБ РФ на 03.12.2026: 100,0000${nb}₽ за 1${nb}€. Суммы в эквиваленте; налоги и книги считаются раздельно.`,
    { exact: true }).waitFor();
  // The sum's note keeps what each region's own note warns of: the dollars are not in it, a balance is stale, the card's debt is.
  await summary.getByText(`Испания 10${nb}000,00${nb}€ + Россия 60${nb}000,00${nb}₽, в эквиваленте. `
    + "Испания: Есть устаревшие остатки — даты у счетов. USD — отдельно, не пересчитано. Россия: Долг по кредитке — со знаком минус, уже вычтен.", { exact: true }).waitFor();
  assert.equal(await summary.locator('[data-figure="free"]').getAttribute("data-tone"), "neutral");
  // The accounts of both regions, each in its own currency, not converted.
  assert.deepEqual((await summary.locator(".ledger-summary-accounts > li > strong").allTextContents()).sort(),
    [`3${nb}000,00${nb}€`, `500,00${nb}$`, `7${nb}000,00${nb}€`, `90${nb}000,00${nb}₽`, `−30${nb}000,00${nb}₽`]);
  assert.equal(await summary.getByRole("progressbar", { name: "Машина" }).getAttribute("aria-valuenow"), "25");
  // The forecast adds the regions' month ends, the roubles at today's rate: kopecks to cents, half a cent up.
  const cents = kopecks => (BigInt(kopecks) < 0n ? -((-BigInt(kopecks) + 50n) / 100n) : (BigInt(kopecks) + 50n) / 100n);
  const both = months => (BigInt(end("ES", months)) + cents(end("RU", months))).toString();
  assert.equal(await summary.locator(".ledger-summary-forecast-figure").textContent(), money(both(3), "€"));
  await summary.getByText("На конец периода: февраль 2027 · рубли по курсу на сегодня", { exact: true }).waitFor();
  assert.equal(await marks(), 4);
  await widths("all");
  // The wide dashboard with the seed's money: the chart stands 300 px high in its column (160 px in the prototype's
  // grid); the columns themselves are proven below, with a task waiting.
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.waitForTimeout(150);
  assert.equal(await summary.locator(".ledger-line-field").evaluate(node => Math.round(node.getBoundingClientRect().height)), 300);
  if (shots) {
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await page.waitForTimeout(150);
    await page.screenshot({ path: resolve(shots, "summary-all-2560-dark.png") });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  assert.equal(await summary.locator(".ledger-line-field").evaluate(node => Math.round(node.getBoundingClientRect().height)), 160);
  await regionSwitch.getByRole("radio", { name: "Испания" }).click();
  // The figure itself: its folded rows (docs/specs/2026-12-13-ui-breakdown-design.md) say the total again.
  await summary.locator(".ledger-summary-value").getByText(`7${nb}117,80${nb}€`, { exact: true }).first().waitFor();
  assert.equal(await summary.getByText("Рубли пересчитаны", { exact: false }).count(), 0, "строка о курсе только во «Все»");

  // Stage C: «Обзор» is the summary alone — the regions' envelopes, the budget card and the context bar live elsewhere.
  assert.equal(await body.getByRole("region", { name: "Испания · EUR" }).count(), 0, "конверты ушли с «Обзора»");
  assert.equal(await body.getByText("Бюджет месяца", { exact: false }).count(), 0, "карточка бюджета ушла с «Обзора»");
  assert.equal(await page.getByRole("region", { name: "Контекст расчётов" }).count(), 0, "над «Обзором» нет строки контекста");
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

  await widths("region");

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

  // Back to «Все»: the same sums and rows as at opening, nothing left of a region.
  await regionSwitch.getByRole("radio", { name: "Все" }).click();
  assert.deepEqual(await figures(), [["Свободно сейчас", `7${nb}714,81${nb}€`], ["На счетах", `10${nb}600,00${nb}€`],
    ["Ожидается по счетам", `0,00${nb}€`], ["Резервы и обязательства", "нет данных"]]);
  assert.equal(await summary.locator(".ledger-summary-accounts > li").count(), 5);
  assert.equal(await summary.getByRole("progressbar").count(), 1);
  await summary.getByText("Рубли пересчитаны", { exact: false }).waitFor();

  // A figure leads to its source.
  await summary.getByRole("button", { name: "К счетам" }).click();
  await sectionShown(page, "Банковские счета");
  // Stage C: «Состав суммы» of the first figure opens «Конверты» — the envelopes with the tax target and the month's budget.
  await page.goBack();
  await body.getByRole("region", { name: "Сводка денег" }).getByRole("button", { name: "Состав суммы" }).click();
  await sectionShown(page, "Конверты");
  assert.equal(new URL(page.url()).pathname, workspacePath + "/cashflow");
  await body.getByRole("region", { name: "Испания · EUR" }).waitFor();
  await body.getByRole("region", { name: "Налоговая цель года" }).waitFor();
  await body.getByText("Бюджет месяца", { exact: false }).first().waitFor();
  assert.equal(await body.getByRole("region", { name: "Сводка денег" }).count(), 0, "сводка — только на «Обзоре»");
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
  // No rate either: «Все» says so and shows no sum; the two regions still work.
  assert.deepEqual(await summary.getByRole("radiogroup", { name: "Регион" }).getByRole("radio", { checked: true }).allTextContents(), ["Все"]);
  await summary.getByText("Курса ЦБ РФ нет: сводная сумма недоступна. Обновите «Официальные курсы» в настройках Ledger.", { exact: true }).waitFor();
  assert.deepEqual(await summary.locator(".ledger-summary-value").allTextContents(), ["нет данных", "нет данных", `0,00${nb}€`, "нет данных"]);
  assert.equal(await summary.locator(".ledger-summary-forecast-figure").textContent(), "нет данных");
  await summary.getByText("Нет курса ЦБ РФ: сводный прогноз не считается.", { exact: true }).waitFor();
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

// Stage B: what waits for the owner and the clients' invoices. Synthetic: a client paying in euros, one invoice paid in
// full on 02.12 less the bank's fee, one not paid, and a transfer between two own accounts the owner has not confirmed.
test("этап B: «Требует внимания» и «Счета и поступления»", { timeout: 180_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const sepa = iban => ({ scheme: "sepa", iban, bic: "BBVAESMMXXX" });
  const { id: business } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current",
    currencies: ["EUR"], requisites: sepa("ES7921000813610123456789") });
  const { id: personal } = await call("accounts.create", { bank: "Revolut", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current",
    currencies: ["EUR"], requisites: sepa("ES9121000418450200051332") });
  for (const row of [
    { kind: "business", id: "biz", name: "Synthetic Autónomo", taxId: "X1234567L", address: "Calle Sintética 1, 46001 València" },
    { kind: "client", id: "acme", businessId: "biz", name: "Synthetic Corp", country: "US", taxId: "US000000000", taxKind: "non_eu_business", address: "1 Synthetic Street, Austin TX" },
    { kind: "contract", id: "acme", clientId: "acme", reference: "Services 2026", conversion: { kind: "none" } },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { clientId: "acme", contractId: "acme", contour: "autonomo", currency: "EUR", accountId: business });
  const series = { contractId: "acme", code: "ACME", lastBefore: { year: 2026, n: 0 } };
  await call("invoices.setSeries", { ...series, confirmation: (await call("invoices.previewSeries", series)).token });
  const csv = async (id, lines) => {
    const content = ["id,date,amount,currency,description", ...lines].join("\n") + "\n";
    const preview = await call("accounts.previewImport", { id, format: "csv", content });
    await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  };
  await csv(business, ["r1,2026-12-02,5490.00,EUR,Synthetic Corp payment", "t1,2026-12-01,-1000.00,EUR,Traspaso a cuenta propia"]);
  await csv(personal, ["t2,2026-12-01,1000.00,EUR,Traspaso desde cuenta propia"]);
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
  assert.equal((await call("accounts.transfers")).suggested.length, 1, "посев: один предложенный перевод");
  await post("/owner/revoke", token);

  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-03T10:00:00Z" }, workspacePath);
  await page.setViewportSize({ width: 1440, height: 1150 });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const summary = page.locator("#body").getByRole("region", { name: "Сводка денег" });
  const attention = summary.getByRole("region", { name: "Требует внимания" });
  const invoices = summary.getByRole("region", { name: "Счета и поступления" });
  await attention.getByRole("button").first().waitFor();

  // One thing waits: the transfer. Nothing else of the seed asks for a decision.
  assert.deepEqual(await attention.getByRole("button").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label"))), ["Переводы между своими счетами: 1"]);
  assert.equal(await attention.locator(".ledger-badge").textContent(), "1 задача");
  // The client paid 5 500,00 € on 02.12, the bank kept 10,00 €: 5 490,00 € came and the invoice is paid. 7 800,00 € wait.
  await invoices.locator("table").waitFor();
  assert.deepEqual(await invoices.locator("dl > div").evaluateAll(nodes => nodes.map(node => [node.querySelector("dt").textContent, node.querySelector("dd").textContent])),
    [["Получено в декабре", `5${nb}490,00${nb}€`], ["Ожидается", `7${nb}800,00${nb}€`]]);
  assert.deepEqual(await invoices.locator("tbody tr").evaluateAll(rows => rows.map(row => [...row.children].map(cell => cell.textContent))), [
    ["Synthetic CorpACME/2026/2", "02.12.2026", "Ждёт оплаты", `7${nb}800,00${nb}€`], ["Synthetic CorpACME/2026/1", "01.12.2026", "Оплачен", `5${nb}500,00${nb}€`]]);
  // «Ожидается по счетам» above says the same sum.
  assert.equal(await summary.locator('[data-figure="expected"] .ledger-summary-value').textContent(), `7${nb}800,00${nb}€`);

  // The prototype's rows at 1440: the forecast 1.9 of «Требует внимания», the invoices 1.35 of the accounts.
  const ratio = async (a, b) => Math.round((await a.boundingBox()).width / (await b.boundingBox()).width * 100) / 100;
  const forecast = summary.getByRole("region", { name: "Прогноз остатка" });
  const accounts = summary.getByRole("region", { name: "Счета и накопления" });
  assert.deepEqual([await ratio(forecast, attention), await ratio(invoices, accounts)], [1.9, 1.35]);
  assert.ok((await invoices.boundingBox()).y > (await forecast.boundingBox()).y + 50, "счета — второй ряд");
  for (const [width, theme] of [[1440, "light"], [1163, "light"], [1163, "dark"], [390, "light"], [390, "dark"]]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `горизонтальная прокрутка · ${width}`);
    const sizes = await summary.evaluate(root => [...new Set([...root.querySelectorAll("*")].filter(node => [...node.childNodes].some(child =>
      child.nodeType === 3 && child.textContent.trim()) && node.getClientRects().length).map(node => parseFloat(getComputedStyle(node).fontSize)))]);
    assert.ok(sizes.every(size => scale.has(size)), `шкала текста ${sizes} · ${width} ${theme}`);
    if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `summary-b-${width}-${theme}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));

  // The wide dashboard (design/ledger-wide-pages «Итог · Обзор»): the page takes the pane's whole width; from 1500 px the
  // tasks lie as a strip on top, then three columns — the four figures, the forecast over the invoices, the accounts.
  for (const theme of ["light", "dark"]) {
    await page.setViewportSize({ width: 2560, height: 1440 });
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `горизонтальная прокрутка · 2560 ${theme}`);
    const wide = await summary.evaluate(root => {
      const box = selector => root.querySelector(selector).getBoundingClientRect();
      const figures = [...root.querySelectorAll(".ledger-summary-figure")].map(node => node.getBoundingClientRect());
      const [tasks, forecast, invoices, accounts] = [".ledger-attention", ".ledger-summary-forecast-card", ".ledger-invoices-card", ".ledger-summary-accounts-card"].map(box);
      const sizes = [...new Set([...root.querySelectorAll("*")].filter(node => [...node.childNodes].some(child =>
        child.nodeType === 3 && child.textContent.trim()) && node.getClientRects().length).map(node => parseFloat(getComputedStyle(node).fontSize)))];
      return {
        width: Math.round(root.getBoundingClientRect().width),
        rail: figures.every(figure => Math.abs(figure.left - figures[0].left) < 1) && figures.every((figure, index) => !index || figure.top > figures[index - 1].bottom),
        columns: figures[0].right < forecast.left && forecast.right < accounts.left,
        level: new Set([figures[0].top, forecast.top, accounts.top].map(Math.round)).size,
        tasksOnTop: tasks.bottom < figures[0].top,
        invoicesUnderForecast: Math.abs(invoices.left - forecast.left) < 1 && Math.round(invoices.top - forecast.bottom),
        edge: Math.round(root.getBoundingClientRect().right - accounts.right),
        hero: parseFloat(getComputedStyle(root.querySelector('[data-figure="free"] .ledger-summary-value')).fontSize),
        sizes, clipped: [...root.querySelectorAll(".ledger-summary-value, .ledger-summary-forecast-figure")].filter(node => node.scrollWidth > node.clientWidth + 1).length,
      };
    });
    // 2560 less the stand's side panel (221 px) and the two 28 px gutters; 14 px between the forecast and the invoices;
    // the first figure in 40 px.
    assert.deepEqual([wide.width, wide.rail, wide.columns, wide.level, wide.tasksOnTop, wide.invoicesUnderForecast, wide.edge, wide.hero, wide.clipped],
      [2283, true, true, 1, true, 14, 0, 40, 0], `три колонки под полосой задач · 2560 ${theme}`);
    assert.ok(wide.sizes.every(size => scale.has(size) || size === 40), `шкала текста ${wide.sizes} · 2560 ${theme}`);
    if (shots) await page.screenshot({ path: resolve(shots, `summary-wide-2560-${theme}.png`) });
  }
  // The count stands 12 px from the heading; the line of a loading or failed sum stands where the figures will — at the
  // left edge, on the columns' level (review of W1). The line is put in by hand, as the component writes it.
  assert.equal(await attention.evaluate(root => Math.round(root.querySelector(".ledger-badge").getBoundingClientRect().left
    - root.querySelector(".ledger-summary-card-head > div").getBoundingClientRect().right)), 12);
  assert.deepEqual(await summary.evaluate(root => {
    const figures = root.querySelector(".ledger-summary-figures");
    const line = Object.assign(document.createElement("p"), { className: "ledger-summary-muted ledger-summary-figures-state", textContent: "Загрузка сводки…" });
    figures.before(line); figures.style.display = "none";
    const [box, page, forecast] = [line, root, root.querySelector(".ledger-summary-forecast-card")].map(node => node.getBoundingClientRect());
    line.remove(); figures.style.display = "";
    return [Math.round(box.left - page.left), Math.round(box.top - forecast.top)];
  }), [0, 0]);
  // The strip: the one task's tile is 460 px wide and does not stretch across the page; five tasks stand in one row
  // (the page's 2283 px less four 14 px gaps, by five: 445 px each). The four more tiles are copies of the first, made
  // here and taken away: the seed has one task.
  const tiles = () => attention.locator(".ledger-attention-rows > li").evaluateAll(nodes => nodes.map(node => {
    const box = node.getBoundingClientRect(); return [Math.round(box.width), Math.round(box.top)]; }));
  assert.deepEqual((await tiles()).map(([width]) => width), [460]);
  await attention.locator(".ledger-attention-rows").evaluate(list => { for (let index = 0; index < 4; index++) list.append(Object.assign(list.firstElementChild.cloneNode(true), { className: "test-copy" })); });
  const five = await tiles();
  assert.deepEqual([five.map(([width]) => width), new Set(five.map(([, top]) => top)).size], [[445, 445, 445, 445, 445], 1], "пять задач в один ряд");
  await attention.locator(".test-copy").evaluateAll(nodes => nodes.forEach(node => node.remove()));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));

  // Russia issues no invoices: the card leaves, the accounts take the row; «Требует внимания» does not depend on the region.
  await summary.getByRole("radio", { name: "Россия" }).click();
  await invoices.waitFor({ state: "detached" });
  assert.equal(await attention.getByRole("button").count(), 1);
  await summary.getByRole("radio", { name: "Все" }).click();
  await invoices.locator("table").waitFor();

  // A row opens its place; «Все счета» opens the invoices.
  await invoices.getByRole("button", { name: "Все счета" }).click();
  await sectionShown(page, "Счета");
  await page.goBack();
  await page.locator("#body").getByRole("region", { name: "Требует внимания" }).getByRole("button", { name: "Переводы между своими счетами: 1" }).click();
  await sectionShown(page, "Разбор");
  assert.deepEqual(errors, []);
});
