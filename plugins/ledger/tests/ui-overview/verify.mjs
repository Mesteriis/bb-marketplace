// «Обзор» against the real server: figures, the money chart, pending work and the month's side facts.
// Run with the native-workspace stand variables (see tests/native-workspace/README.md).
// LEDGER_OVERVIEW_SHOTS saves screenshots; LEDGER_OVERVIEW_REFERENCE (a PNG) adds a side-by-side comparison.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, openSection, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_OVERVIEW_SHOTS;
const reference = process.env.LEDGER_OVERVIEW_REFERENCE;
const nb = " ";

async function seed(bb, rpc, token) {
  for (const row of [
    { kind: "business", id: "biz", name: "Компания проверки" },
    { kind: "client", id: "client", businessId: "biz", name: "Клиент проверки" },
    { kind: "contract", id: "deal", clientId: "client", reference: "Договор услуг", conversion: { kind: "none" } },
    { kind: "contractVersion", id: "deal-v1", contractId: "deal", version: 1, startsOn: "2026-01-01", source: "Учебные условия" },
    { kind: "project", id: "project", clientId: "client", name: "Проект проверки" },
    { kind: "rate", id: "rate", contractId: "deal", projectId: "project", minor: "4500", currency: "EUR", unit: "hour",
      source: "Учебная ставка", startsOn: "2026-01-01", endsBefore: null },
  ]) await rpc("registry.add", { token, ...row });
  await rpc("registry.setSettlement", { token, clientId: "client", contractId: "deal", contour: "autonomo", currency: "EUR", accountId: "BBVA" });
  const db = bb.storage.database();
  db.exec(`INSERT INTO ledger_bank_operations VALUES
    ('BBVA','sep','2026-09-10','520000','EUR','Поступление'),
    ('BBVA','oct','2026-10-10','735000','EUR','Поступление'),
    ('BBVA','nov','2026-11-10','640000','EUR','Поступление'),
    ('BBVA','wait-oct','2026-10-30','73500','EUR','Ожидает'),
    ('BBVA','wait-nov','2026-11-28','120000','EUR','Ожидает')`);
  for (const id of ["sep", "oct", "nov"]) {
    await rpc("bank.accountNonInvoice", { token, clientId: "client", contractId: "deal", operation: { account: "BBVA", id }, reason: "Учебное поступление" });
  }
  let number = 0;
  const expense = (date, minor, currency = "EUR") => rpc("expense_save", { token, projectId: "project", id: `e${++number}`,
    supplier: "Поставщик проверки", category: "other", date, minor, currency, basis: "Проверка" });
  await expense("2026-07-10", "10000");
  await expense("2026-09-05", "160000");
  await expense("2026-10-05", "248000");
  await expense("2026-11-03", "120000");
  await expense("2026-11-20", "65000");
  await expense("2026-11-21", "990000", "RUB");
  const { createTimeStore } = await import("../../src/adapters/bb/time/store.ts");
  createTimeStore(db).insert({
    id: "worklog", source: "manual", sourceId: null, state: "submitted", remoteId: null,
    target: { projectId: "project", contractId: "deal", taskId: "local-task", jira: null },
    startedAt: "2026-11-12T08:00:00Z", seconds: 169 * 3600 + 32 * 60, comment: "",
  });
}

test("обзор: показатели, движение денег, ближайшие сверки, подтверждено, часы и события", { timeout: 180_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-02T10:00:00Z") });
  const { bb, post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(bb, rpc, token);
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-02T10:00:00Z" }, workspacePath + "/month");
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const bar = page.getByRole("region", { name: "Контекст расчётов" });
  await bar.getByText("Декабрь 2026", { exact: true }).waitFor();
  await bar.getByRole("button", { name: "Предыдущий месяц" }).click();
  await bar.getByText("Ноябрь 2026", { exact: true }).waitFor();

  // 1. Subtitle from the shared context; no second month switcher or client selector on the screen.
  await body.getByText("Клиент проверки · Договор услуг · EUR", { exact: true }).waitFor();
  // Stage C: the chosen month and contract survive a visit to «Обзор», which has no context bar of its own.
  await openSection(page, "Обзор");
  await body.getByRole("region", { name: "Сводка денег" }).waitFor();
  assert.equal(await bar.count(), 0);
  await openSection(page, "Месяц договора");
  await bar.getByText("Ноябрь 2026", { exact: true }).waitFor();
  await body.getByText("Клиент проверки · Договор услуг · EUR", { exact: true }).waitFor();
  assert.equal(await body.locator(".ledger-overview").getByRole("group", { name: "Расчётный месяц" }).count(), 0);

  // 2. Three figures in one card, coloured by tone; the rouble expense is named apart.
  const totals = body.getByRole("region", { name: "Итоги месяца · EUR" });
  await totals.waitFor();
  assert.deepEqual(await totals.locator(".ledger-metric").evaluateAll(items => items.map(item =>
    [item.querySelector("dt").textContent, item.querySelector("dd").textContent, item.querySelector("dd").dataset.tone])), [
    ["Поступления", `6${nb}400,00${nb}€`, "success"], ["Расходы", `1${nb}850,00${nb}€`, "warning"], ["Разница", `4${nb}550,00${nb}€`, "success"],
  ]);
  await totals.getByText(`и 9${nb}900,00${nb}₽ в другой валюте, не пересчитаны`, { exact: true }).waitFor();
  const metricSize = await totals.locator(".ledger-metric dd").first().evaluate(node => parseFloat(getComputedStyle(node).fontSize));
  assert.ok(metricSize <= 22, `Размер показателя ${metricSize}px`);

  // 3. Money by month: a figure with a hidden table for screen readers, six months listed.
  const chart = body.getByRole("figure", { name: "Движение денег" });
  assert.deepEqual(await chart.locator("table tbody tr").evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.textContent))), [
    ["Июнь", `0,00${nb}€`, `0,00${nb}€`], ["Июль", `0,00${nb}€`, `100,00${nb}€`], ["Август", `0,00${nb}€`, `0,00${nb}€`],
    ["Сентябрь", `5${nb}200,00${nb}€`, `1${nb}600,00${nb}€`], ["Октябрь", `7${nb}350,00${nb}€`, `2${nb}480,00${nb}€`],
    ["Ноябрь", `6${nb}400,00${nb}€`, `1${nb}850,00${nb}€`],
  ]);
  assert.deepEqual(await chart.locator(".ledger-bar-legend li").allTextContents(), ["Поступления", "Расходы"]);

  // 4. Pending work, most urgent first, one primary action.
  const pending = body.getByRole("region", { name: "Ближайшие сверки" });
  assert.deepEqual((await pending.locator("li").allInnerTexts()).map(text => text.split("\n").slice(0, 2)), [
    ["BBVA · EUR", "Выписка за ноябрь 2026"], ["BBVA · EUR", "Выписка за октябрь 2026"], ["Закрытие · ноябрь 2026", "Шаг «Расчёт»"],
    ["Объяснить банковское расхождение", "Проверка месяца · ноябрь 2026"],
  ]);
  await pending.getByText("Ожидает действия, по данным на 02.12.2026", { exact: true }).waitFor();
  // Row actions line up whether or not the row has a sum.
  const edges = await pending.locator(".ledger-row-action").evaluateAll(buttons => buttons.map(button => Math.round(button.getBoundingClientRect().right)));
  assert.equal(new Set(edges).size, 1, `Края действий строк: ${edges}`);

  // 5. The side column: confirmed receipts and their state, hours by project, the last events.
  const side = body.getByRole("complementary", { name: "Месяц в деталях" });
  const confirmed = side.getByRole("region", { name: "Подтверждено · ноябрь 2026" });
  await confirmed.getByText(`6${nb}400,00${nb}€`, { exact: true }).waitFor();
  await confirmed.getByText("Ждут сверки: 1", { exact: true }).waitFor();
  const hours = side.getByRole("region", { name: "Часы месяца" });
  await hours.getByText("169 ч 32 мин", { exact: true }).first().waitFor();
  assert.deepEqual(await hours.locator("dl div").evaluateAll(rows => rows.map(row => row.innerText.split("\n"))), [["Проект проверки", "169 ч 32 мин"]]);
  await side.getByRole("region", { name: "Последние события" }).getByRole("button", { name: "Вся история" }).waitFor();
  assert.ok(await side.getByRole("region", { name: "Последние события" }).locator("li").count() <= 5);
  // The radar's summary (its threads are hidden in BB): the same line as its header, from Ledger's own data.
  const radarCard = side.getByRole("region", { name: "Фискальный радар" });
  await radarCard.getByText("законы в очереди 0 · возможности в очереди 0, в работе 0", { exact: true }).waitFor();
  await radarCard.getByRole("button", { name: "Открыть радар" }).waitFor();

  for (const [width, theme] of [[1440, "dark"], [1163, "light"], [390, "light"]]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `ширина ${width}`);
    // One primary action on the screen; «Новый счёт» of the top bar belongs to the shell, not to the screen.
    assert.deepEqual(await body.locator("main").locator('[data-rank="primary"], .ledger-record-primary, .lw-primary').filter({ visible: true }).allTextContents(),
      ["К сверке"], `одна главная кнопка · ${width}`);
    const layout = await body.locator(".ledger-overview-grid").evaluate(grid => {
      const [main, aside] = [grid.querySelector(".ledger-overview-main"), grid.querySelector(".ledger-overview-side")].map(node => node.getBoundingClientRect());
      return { beside: aside.left >= main.right - 1, bars: grid.querySelectorAll(".ledger-bar-group:not([style*='none'])").length,
        visibleBars: [...grid.querySelectorAll(".ledger-bar-group")].filter(node => getComputedStyle(node).display !== "none").length };
    });
    // Wide: the side column stands beside the main one and the chart shows six months; narrow: below, three months.
    if (width === 390) assert.deepEqual([layout.beside, layout.visibleBars], [false, 3]);
    if (width === 1440) assert.deepEqual([layout.beside, layout.visibleBars], [true, 6]);
    // The figures read at 4.5:1 or more in their tone, and the two series differ in colour.
    const colours = await body.locator(".ledger-overview").evaluate(root => {
      const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      const parse = value => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = value; canvas.fillRect(0, 0, 1, 1); return [...canvas.getImageData(0, 0, 1, 1).data.slice(0, 3)]; };
      const lum = rgb => { const [r, g, b] = rgb.map(v => v / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const card = parse(getComputedStyle(root.querySelector(".ledger-metrics")).backgroundColor);
      const figures = [...root.querySelectorAll(".ledger-metric dd[data-tone]")].map(node => Math.round(ratio(lum(parse(getComputedStyle(node).color)), lum(card)) * 100) / 100);
      const bars = ["received", "spent"].map(series => getComputedStyle(root.querySelector(`.ledger-bar-legend i[data-series="${series}"]`)).backgroundColor);
      return { figures, bars };
    });
    assert.ok(colours.figures.every(value => value >= 4.5), `Контраст показателей ${colours.figures} · ${width} ${theme}`);
    assert.notEqual(colours.bars[0], colours.bars[1], `Цвета рядов графика · ${width} ${theme}`);
    if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `overview-${width}-${theme}.png`) });
    console.log(`PASS ${width} ${theme}: рядом ${layout.beside}, месяцев на графике ${layout.visibleBars}`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });

  // A row opens its own month: the October statement sets October in the bar before the reconciliation opens.
  await pending.getByRole("button", { name: /Выписка за октябрь 2026/ }).click();
  await sectionShown(page, "Банковская сверка");
  await bar.getByText("Октябрь 2026", { exact: true }).waitFor();
  await openSection(page, "Месяц договора");
  await bar.getByRole("button", { name: "Следующий месяц" }).click();
  await bar.getByText("Ноябрь 2026", { exact: true }).waitFor();

  // The primary action leads to the reconciliation.
  await pending.getByRole("button", { name: "К сверке", exact: true }).click();
  await sectionShown(page, "Банковская сверка");
  await openSection(page, "Месяц договора");

  // An empty month: zero figures and one line on the chart, not «Выберите клиента».
  for (let step = 0; step < 6; step++) await bar.getByRole("button", { name: "Предыдущий месяц" }).click();
  await bar.getByText("Май 2026", { exact: true }).waitFor();
  await body.getByText("За эти месяцы нет поступлений и расходов.", { exact: true }).waitFor();
  assert.deepEqual(await body.getByRole("region", { name: "Итоги месяца · EUR" }).locator(".ledger-metric dd").allTextContents(),
    [`0,00${nb}€`, `0,00${nb}€`, `0,00${nb}€`]);
  assert.equal(await body.getByText("Выберите клиента", { exact: false }).count(), 0);
  if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, "overview-empty-1440-light.png") });
  assert.deepEqual(errors, []);

  // Side by side with the owner's chosen reference, at 1440 in the dark theme.
  if (shots && reference) {
    await bar.getByRole("button", { name: "Следующий месяц" }).click();
    for (let step = 0; step < 5; step++) await bar.getByRole("button", { name: "Следующий месяц" }).click();
    await bar.getByText("Ноябрь 2026", { exact: true }).waitFor();
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await body.getByRole("region", { name: "Итоги месяца · EUR" }).getByText(`6${nb}400,00${nb}€`, { exact: true }).waitFor();
    const ours = await page.screenshot({ fullPage: true });
    const compare = await page.context().browser().newPage();
    const img = buffer => `data:image/png;base64,${buffer.toString("base64")}`;
    await compare.setViewportSize({ width: 2960, height: 1200 });
    await compare.setContent(`<body style="margin:0;display:flex;gap:16px;background:#111;color:#eee;font:14px system-ui">
      <figure style="margin:0;width:1480px"><figcaption>Эталон (выбран владельцем)</figcaption><img style="width:100%" src="${img(await readFile(reference))}"></figure>
      <figure style="margin:0;width:1440px"><figcaption>Результат · 1440 · тёмная</figcaption><img style="width:100%" src="${img(ours)}"></figure></body>`);
    await compare.screenshot({ fullPage: true, path: resolve(shots, "overview-compare-1440-dark.png") });
    await compare.close();
  }
});

test("обзор: сбой одной части и всей сводки не гасит остальные блоки", { timeout: 120_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-02T10:00:00Z") });
  const { bb, post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(bb, rpc, token);
  await post("/owner/revoke", token);
  let mode = "bank";
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-02T10:00:00Z",
    fail: method => mode === "all" && method === "workspace.overview" ? { code: "unavailable", message: "Синтетический сбой обзора" } : undefined,
    respond: (method, value) => mode === "bank" && method === "workspace.overview"
      ? { ...value, bank: [], problems: [{ part: "bank", message: "Не удалось прочитать операции к сверке." }] } : value,
  }, workspacePath + "/month");
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const bar = page.getByRole("region", { name: "Контекст расчётов" });
  await bar.getByText("Декабрь 2026", { exact: true }).waitFor();
  await bar.getByRole("button", { name: "Предыдущий месяц" }).click();
  // The bank part failed: the figures and the chart stay, the pending card names the failure.
  const pending = body.getByRole("region", { name: "Ближайшие сверки" });
  await pending.getByText("Не удалось прочитать операции к сверке.", { exact: true }).waitFor();
  await body.getByRole("region", { name: "Итоги месяца · EUR" }).getByText(`6${nb}400,00${nb}€`, { exact: true }).waitFor();
  assert.equal(await pending.getByText("Выписка за ноябрь 2026", { exact: true }).count(), 0);
  // The whole summary failed: the hours and the events still show beside the error.
  mode = "all";
  await bar.getByRole("button", { name: "Предыдущий месяц" }).click();
  await bar.getByText("Октябрь 2026", { exact: true }).waitFor();
  const failure = body.locator(".ledger-overview-main").getByRole("alert");
  await failure.waitFor();
  assert.equal(await failure.textContent(), "Связь с Ledger недоступна.");
  const side = body.getByRole("complementary", { name: "Месяц в деталях" });
  await side.getByRole("region", { name: "Часы месяца" }).waitFor();
  await side.getByRole("region", { name: "Последние события" }).waitFor();
  assert.deepEqual(errors, []);
});

test("обзор: журнал читается один раз, часы месяца — из кэша сеанса, реестр — один раз", { timeout: 120_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-02T10:00:00Z") });
  const { bb, post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(bb, rpc, token);
  await post("/owner/revoke", token);
  const { page, errors, calls } = await openLedger(t, { post, rpc, time: "2026-12-02T10:00:00Z" }, workspacePath + "/month");
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const bar = page.getByRole("region", { name: "Контекст расчётов" });
  const hours = body.getByRole("region", { name: "Часы месяца" });
  await bar.getByText("Декабрь 2026", { exact: true }).waitFor();
  await hours.getByText("0 мин", { exact: true }).waitFor();
  for (const [step, shown] of [["Предыдущий месяц", "Ноябрь 2026"], ["Предыдущий месяц", "Октябрь 2026"], ["Следующий месяц", "Ноябрь 2026"]]) {
    await bar.getByRole("button", { name: step }).click();
    await bar.getByText(shown, { exact: true }).waitFor();
    await body.getByRole("region", { name: `Подтверждено · ${shown.toLowerCase()}` }).waitFor();
  }
  await hours.getByText("169 ч 32 мин", { exact: true }).first().waitFor();
  const log = method => calls.log.filter(call => call.method === method).map(call => call.input);
  // November was read once and taken from the session cache on return; the journal does not follow the month.
  assert.deepEqual(log("time.calendar").map(input => input.anchor), ["2026-12-01", "2026-11-01", "2026-10-01"]);
  assert.equal(log("workspace.activity").length, 1);
  assert.equal(log("workspace.registry").length, 1);
  // «Обновить часы» reads the month again.
  await hours.getByRole("button", { name: "Обновить часы" }).click();
  await page.waitForTimeout(300);
  assert.deepEqual(log("time.calendar").map(input => input.anchor).at(-1), "2026-11-01");
  assert.equal(log("time.calendar").length, 4);
  assert.deepEqual(errors, []);
});
