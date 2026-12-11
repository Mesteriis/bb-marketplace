// «Цели», «Прогноз» и «Индивидуальная / общая» against the real server: a goal with its computed contribution, a new
// goal through the dialog, the allocation of a shared account, the 12-month table with a dip and its sources, a «что
// если» beside the base that saves nothing, the plan line on «Обзор» and both filings of model 100 side by side.
// 1440 and 390 px, light and dark. Run with the native-workspace stand variables; LEDGER_PLAN_SHOTS saves screenshots.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, openSection, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_PLAN_SHOTS;
const nb = " ";
// 27 — the three figures of «Прогноз» (the prototype's cards; the shell's scale has it for the area's title).
const allowedFontSizes = [11, 12, 13, 15, 20, 22, 27];

async function seed(bb, rpc, token) {
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const bank = await call("accounts.create", {
    bank: "BBVA", holder: "Синтетический Владелец", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"],
    requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" },
  });
  const tbank = await call("accounts.create", { bank: "Т-Банк", holder: "Синтетический Держатель", country: "RU", purpose: "personal", kind: "current",
    currencies: ["RUB"], requisites: { scheme: "ru", account: "40702810700000004321", bik: "044525999", correspondentAccount: "30101810600000000999",
      inn: "7700000000", kpp: "770001001", bankName: "АО «Синтетический банк»" } });
  const content = ["id,date,amount,currency,description",
    "i9,2026-09-25,2000.00,EUR,Transferencia cliente Síntesis", "i10,2026-10-25,2000.00,EUR,Transferencia cliente Síntesis",
    "i11,2026-11-25,2000.00,EUR,Transferencia cliente Síntesis",
    "g9,2026-09-10,-600.00,EUR,Mercadona Síntesis", "g10,2026-10-10,-600.00,EUR,Mercadona Síntesis", "g11,2026-11-10,-600.00,EUR,Mercadona Síntesis",
  ].join("\n") + "\n";
  const preview = await call("accounts.previewImport", { id: bank.id, format: "csv", content });
  await call("accounts.applyImport", { id: bank.id, format: "csv", content, confirmation: preview.token });
  await call("personal.label", { operations: ["g9", "g10", "g11"].map(id => ({ account: bank.id, id })), category: "groceries" });
  // Rubles to an acquaintance for euros: «Обмен валюты», 120 000 ₽ a month.
  const rubles = ["id,date,amount,currency,description", "x9,2026-09-15,-120000.00,RUB,Перевод знакомому", "x10,2026-10-15,-120000.00,RUB,Перевод знакомому",
    "x11,2026-11-15,-120000.00,RUB,Перевод знакомому"].join("\n") + "\n";
  const ruPreview = await call("accounts.previewImport", { id: tbank.id, format: "csv", content: rubles });
  await call("accounts.applyImport", { id: tbank.id, format: "csv", content: rubles, confirmation: ruPreview.token });
  await call("personal.label", { operations: ["x9", "x10", "x11"].map(id => ({ account: tbank.id, id })), sphere: "exchange" });
  // Seven-digit sums in Russia: the forecast's numbers must not break inside at 1163 px.
  bb.storage.database().prepare("INSERT INTO ledger_account_balances (account, currency, product, on_date, minor) VALUES (?, ?, ?, ?, ?)")
    .run(tbank.id, "RUB", "account", "2026-12-01", "868696000");
  await call("subscriptions.create", { id: "5f0c7a51-8a39-4c71-9d0b-3b7b4f3f9a10", title: "Аренда квартиры", minor: "150000", currency: "EUR",
    region: "ES", period: "month", nextDate: "2026-12-28", sphere: "personal", category: "housing" });
  bb.storage.database().prepare("INSERT INTO ledger_account_balances (account, currency, product, on_date, minor) VALUES (?, ?, ?, ?, ?)")
    .run(bank.id, "EUR", "account", "2026-12-01", "400000");
  await call("goals.save", { id: "car", title: "Машина", kind: "target", region: "ES", targetMinor: "600000", cushionMonths: null,
    deadline: "2027-06-30", account: bank.id, contributionMinor: null });
  await call("goals.allocate", { account: bank.id, rows: [{ goal: "car", minor: "150000" }] });
  await call("irpf.saveFamily", { marriedOn: "2025-05-10", spouseResident: true, spouseIncomeMinor: "0", children: [] });
}

test("цели, прогноз, «что если», карточка «Обзора» и общая декларация", { timeout: 240_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T09:00:00Z") });
  const { bb, post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(bb, rpc, token);
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-04T09:00:00Z" }, workspacePath + "/cashflow");
  await page.addStyleTag({ content: ":root { --success: #1f8a5b; --warning: #b26b00; --destructive: #c4314b; }" +
    ":root.dark { --success: #4cc38a; --warning: #f0b357; --destructive: #ff6b81; }" });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  const text = async locator => (await locator.innerText()).replace(/\s+/gu, " ").trim();

  /** Sums split over two lines inside a number, and stacked captions wider than their column. */
  const breaks = (selector) => page.evaluate(query => {
    const broken = [];
    const sum = /[−-]?\d{1,3}(?:\u00a0\d{3})*,\d{2}\u00a0[€₽]/gu;
    for (const cell of document.querySelectorAll(`${query} td`)) {
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const match of node.textContent.matchAll(sum)) {
          const range = document.createRange();
          range.setStart(node, match.index);
          range.setEnd(node, match.index + match[0].length);
          if (new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size > 1) broken.push(match[0]);
        }
      }
      const before = getComputedStyle(cell, "::before");
      if (before.content && before.content !== "none" && getComputedStyle(cell).display === "grid") {
        const canvas = document.createElement("canvas").getContext("2d");
        canvas.font = `${before.fontWeight} ${before.fontSize} ${before.fontFamily}`;
        const caption = cell.dataset.label ?? "";
        const column = parseFloat(getComputedStyle(cell).gridTemplateColumns.split(" ")[0]);
        if (caption && canvas.measureText(caption).width > column + 0.5) broken.push(caption);
      }
      for (const button of cell.querySelectorAll("button")) if (button.getClientRects().length && button.offsetHeight > 30) broken.push(button.innerText);
    }
    return broken;
  }, selector);

  async function shoot(name, selector) {
    for (const [width, theme] of [[1440, "light"], [1440, "dark"], [390, "light"], [390, "dark"]]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
      await page.waitForTimeout(150);
      const facts = await page.evaluate(([sizes, query]) => {
        const node = document.querySelector(query);
        const odd = [...node.querySelectorAll("*")].filter(item => item.checkVisibility() && [...item.childNodes]
          .some(child => child.nodeType === 3 && child.textContent.trim()))
          .map(item => [item.tagName, item.textContent.trim().slice(0, 30), parseFloat(getComputedStyle(item).fontSize)])
          .filter(([, , size]) => !sizes.includes(size));
        return { overflow: document.documentElement.scrollWidth - innerWidth, odd };
      }, [allowedFontSizes, selector]);
      assert.equal(facts.overflow <= 0, true, `горизонтальная прокрутка · ${name} ${width} ${theme}`);
      assert.deepEqual(facts.odd, [], `размеры текста вне шкалы · ${name} ${width} ${theme}`);
      if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `plan-${name}-${width}-${theme}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
  }
  if (shots) await mkdir(shots, { recursive: true });

  // «Конверты»: the nearest goal and the first dip under the month's budget.
  await sectionShown(page, "Конверты");
  const card = body.getByRole("region", { name: "Бюджет месяца" });
  const plan = card.locator(".ledger-budget-card-plan");
  await plan.first().waitFor();
  assert.match(await text(plan.first()), /^цель «Машина»: 1\s500,00\s€ из 6\s000,00\s€ к 30\.06\.2027 · (идёт по плану|отстаёт) · провал с /u);
  // 390 px: the region names of the card are never broken inside the word.
  await page.setViewportSize({ width: 390, height: 1000 });
  const regions = await card.locator("dt").evaluateAll(items => items.map(item => {
    const range = document.createRange();
    range.selectNodeContents(item);
    return [item.textContent, new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size];
  }));
  assert.deepEqual(regions, [["Испания", 1], ["Россия", 1]]);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await card.getByRole("button", { name: "Открыть бюджет" }).click();
  await sectionShown(page, "Бюджет");
  const tabs = body.getByRole("tablist", { name: "Разделы бюджета" });

  // «Цели»: 6 000 − 1 500 = 4 500 over December–June, 7 contributions: 642,86 → 650 €.
  await tabs.getByRole("tab", { name: "Цели" }).click();
  const spain = body.getByRole("list", { name: "Цели · Испания" });
  await spain.locator("li").first().waitFor();
  const row = await text(spain.locator("li").first());
  assert.ok(row.startsWith(`Машина Взнос 650,00${nb}€ в месяц (расчётный) · срок 30.06.2027`.replace(/\s+/gu, " ")), row);
  await body.getByRole("region", { name: "Цели · Россия" }).getByText("Целей нет — заведите подушку или цель накопления.", { exact: true }).waitFor();
  await shoot("goals", ".ledger-budget");

  // A second goal on the same account, then the allocation: more than the balance is refused in the dialog.
  await body.getByRole("button", { name: "Новая цель", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Новая цель" });
  await dialog.getByRole("textbox", { name: "Название" }).fill("Отпуск");
  await dialog.getByRole("textbox", { name: "Сумма цели, €" }).fill("2000");
  await dialog.getByRole("textbox", { name: /Взнос в месяц/u }).fill("200");
  await dialog.getByRole("button", { name: "Завести цель" }).click();
  await dialog.waitFor({ state: "detached" });
  await spain.getByText("Отпуск", { exact: true }).waitFor();
  await body.getByRole("button", { name: /^Распределить остаток: BBVA/u }).click();
  const allocate = page.getByRole("dialog", { name: /^Распределить/u });
  await allocate.getByRole("textbox", { name: "Отпуск" }).fill("3000");
  await allocate.getByText("Распределено больше остатка счёта.", { exact: true }).waitFor();
  assert.equal(await allocate.getByRole("button", { name: "Сохранить распределение" }).isDisabled(), true);
  await allocate.getByRole("textbox", { name: "Отпуск" }).fill("500");
  await allocate.getByRole("button", { name: "Сохранить распределение" }).click();
  await allocate.waitFor({ state: "detached" });
  await body.getByText(/нераспределено 2\s000,00/u).waitFor();

  // «Прогноз» is a section of «Cash Flow» of its own (the prototype's screen); «Бюджет» keeps «Месяц» and «Цели».
  assert.deepEqual(await tabs.getByRole("tab").allTextContents(), ["Месяц", "Цели"]);
  await openSection(page, "Прогноз");
  await sectionShown(page, "Прогноз");
  assert.equal(new URL(page.url()).pathname, workspacePath + "/forecast");
  // 12 months, the dip marked, the sources of a month, «что если» beside the base.
  const table = body.getByRole("table", { name: "Прогноз по месяцам · Испания" });
  await table.locator("tbody tr").first().waitFor();
  // The plan shows the months of the chosen period: a quarter at opening.
  assert.equal(await table.locator("tbody tr").count(), 3);
  assert.equal(await text(table.locator("tbody tr").first().locator("td").first()), "дек 2026");
  assert.equal(await table.getByRole("button", { name: "Источники: дек 2026" }).innerText(), "дек 2026");
  const region = body.getByRole("region", { name: "Прогноз · Испания" });
  // The prototype's three figures; without a scenario the effect is a dash. The chart opens on a quarter: today and three months.
  const figures = () => region.locator(".ledger-plan-figure").evaluateAll(cards => cards.map(card =>
    [card.querySelector(".ledger-plan-label").textContent, card.querySelector(".ledger-plan-value").textContent, card.dataset.tone]));
  const before = await figures();
  assert.deepEqual(before.map(row => row[0]), ["Остаток на начало", "Прогноз на конец периода", "Эффект сценария"]);
  assert.deepEqual(before[2].slice(1), ["—", "neutral"]);
  const chart = region.getByRole("region", { name: "Прогноз остатка" });
  const marks = () => chart.locator(".ledger-line-mark:not(.ledger-line-mark-compare)").count();
  assert.deepEqual(await chart.getByRole("radio", { checked: true }).allTextContents(), ["Квартал"]);
  assert.equal(await marks(), 4);
  await chart.getByRole("radio", { name: "Год" }).click();
  assert.equal(await marks(), 13);
  assert.equal(await table.locator("tbody tr").count(), 12);
  await chart.getByRole("radio", { name: "Квартал" }).click();
  assert.equal(await chart.locator(".ledger-line-compare").count(), 0);
  assert.equal(await chart.locator(".ledger-badge").textContent(), "Прогноз");
  // The chart 1.9 of «Что если» beside it at 1440, as the prototype's row.
  const whatIf = region.getByRole("region", { name: "Что если" });
  assert.equal(Math.round((await chart.boundingBox()).width / (await whatIf.boundingBox()).width * 100) / 100, 1.9);
  assert.match(await text(region.getByRole("status").first()), /^Провал с /u);
  await table.getByRole("button", { name: "Источники: янв 2027" }).click();
  const sources = body.getByRole("definition").filter({ hasText: "" });
  assert.ok(sources);
  await body.getByLabel("Источники · янв 2027").getByText(/Среднее поступлений за 09\.2026–11\.2026/u).waitFor();
  await body.getByLabel("Источники · янв 2027").getByText(/Аренда квартиры/u).waitFor();
  await shoot("forecast", ".ledger-plan");

  // The wide dashboard (docs/specs/2026-12-11-ui-wide-dashboard-design.md, W2). At 1440 the month unfolds in the table
  // and the right column's own card of it is not shown; from 1500 px of the pane the month stands in the right
  // column, 460 px wide and 14 px from the centre, and the table does not unfold.
  const context = region.getByRole("complementary", { name: "Выбранный месяц и соседние разделы" });
  const inspector = context.getByRole("region", { name: "Выбранный месяц" });
  const unfolded = table.locator("tr.ledger-table-detail");
  assert.deepEqual([await inspector.isVisible(), await unfolded.isVisible()], [false, true], "1440: месяц раскрыт в таблице");
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "горизонтальная прокрутка · 2560");
  assert.deepEqual([await inspector.isVisible(), await unfolded.isVisible()], [true, false], "2560: месяц в правой колонке");
  assert.deepEqual(await region.evaluate(root => {
    const box = selector => root.querySelector(selector).getBoundingClientRect();
    const [centre, side, graph, whatIf, plan] = [".ledger-plan-centre", ".ledger-plan-context", '[aria-label="Прогноз остатка"]', '[aria-label="Что если"]',
      '[aria-label="План движения денег"]'].map(box);
    return { side: Math.round(side.width), gap: Math.round(side.left - centre.right), edge: Math.round(root.getBoundingClientRect().right - side.right),
      level: Math.round(side.top - centre.top), ratio: Math.round(graph.width / whatIf.width * 100) / 100, plan: Math.round(plan.width - centre.width),
      chart: Math.round(box(".ledger-line-field").height) };
  }), { side: 460, gap: 14, edge: 0, level: 0, ratio: 1.4, plan: 0, chart: 300 });
  assert.equal(await text(inspector.getByRole("heading", { level: 2 })), "Январь 2027");
  assert.equal(await inspector.locator("header").getAttribute("aria-live"), "polite", "смена месяца в колонке произносится: заголовок карточки");
  await inspector.getByLabel("Выбранный месяц · янв 2027").getByText(/Аренда квартиры/u).waitFor();
  // The neighbours under it, each with its screen's own sum. «Конверты»: 4 000,00 € on the account less the rent of
  // 1 500,00 € due within the month — 2 500,00 € free.
  const near = name => context.getByRole("region", { name: `Рядом: ${name}` });
  await near("Конверты").locator(".ledger-near-value").waitFor();
  await near("Бюджет").locator(".ledger-near-value").waitFor();
  assert.deepEqual(await context.locator(".ledger-near h2").allTextContents(), ["Бюджет", "Конверты"]);
  assert.equal(await near("Конверты").locator(".ledger-near-value").textContent(), `2${nb}500,00${nb}€`);
  // The seed has no RETA quota, so the social reserve has no data and is not subtracted: the card says so beside the
  // sum, as «Обзор» does (review of W2a).
  assert.equal(await near("Конверты").locator(".ledger-near-note").textContent(), "Свободно · Испания · Не вычтено (нет данных): Соцстрах");
  // «Бюджет»: the usual receipt of 2 000,00 € less the rent of 1 500,00 € — 500,00 € stay free in December.
  assert.deepEqual([await near("Бюджет").locator(".ledger-near-note").textContent(), await near("Бюджет").locator(".ledger-near-value").textContent()],
    ["Остаётся свободным · декабрь 2026", `500,00${nb}€`]);
  // The opened month's row is marked in the plan: the right column says whose numbers it shows.
  assert.deepEqual(await table.locator("tbody tr").evaluateAll(rows => rows.filter(row => getComputedStyle(row).backgroundColor !== "rgba(0, 0, 0, 0)")
    .map(row => row.cells[0].textContent)), ["янв 2027"]);
  if (shots) await page.screenshot({ path: resolve(shots, "forecast-wide-2560.png") });
  // «Закрыть» empties the column's card; the month's button fills it again.
  await inspector.getByRole("button", { name: "Закрыть" }).click();
  assert.equal(await text(inspector.getByRole("heading", { level: 2 })), "Месяц плана");
  // «Открыть» leads to the neighbour, and its screen says the same sum.
  await near("Бюджет").getByRole("button", { name: "Открыть: Бюджет" }).click();
  await sectionShown(page, "Бюджет");
  assert.equal(new URL(page.url()).pathname, workspacePath + "/budget");
  await body.getByText(`500,00${nb}€`).first().waitFor();
  await page.goBack();
  await sectionShown(page, "Прогноз");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await table.locator("tbody tr").first().waitFor();
  await table.getByRole("button", { name: "Источники: янв 2027" }).click();
  await body.getByLabel("Источники · янв 2027").getByText(/Аренда квартиры/u).waitFor();
  await body.getByRole("combobox", { name: "Поступления" }).selectOption({ label: "Изменить на %" });
  await body.getByRole("textbox", { name: "Процент, ±" }).fill("50");
  await body.getByRole("button", { name: "Посчитать", exact: true }).click();
  await table.getByRole("columnheader", { name: "Что если" }).waitFor();
  // Receipts half as large again: the scenario ends above the base — a plus, the success ink, a second line with its legend.
  const after = await figures();
  assert.match(after[2][1], /^\+/u);
  assert.equal(after[2][2], "success");
  assert.deepEqual([after[0][1], after[1][1]], [before[0][1], before[1][1]], "базовые цифры сценарий не меняет");
  assert.equal(await chart.locator(".ledger-line-compare").count(), 1);
  assert.deepEqual(await chart.locator(".ledger-line-legend > span").allTextContents(), ["Базовый прогноз", "Что если"]);
  assert.equal(await chart.locator(".ledger-badge").textContent(), "Сценарий");
  await whatIf.getByRole("status").getByText("относительно базового", { exact: false }).waitFor();
  await shoot("scenario", ".ledger-plan");
  // The scenario is Spain's: Russia shows no second line and no effect of it; back in Spain it is still there.
  const regionSwitch = body.getByRole("radiogroup", { name: "Регион прогноза" });
  await regionSwitch.getByRole("radio", { name: "Россия" }).click();
  await body.getByRole("table", { name: "Прогноз по месяцам · Россия" }).waitFor();
  const russia = body.getByRole("region", { name: "Прогноз · Россия" });
  assert.equal(await russia.locator(".ledger-line-compare").count(), 0);
  assert.equal(await russia.locator('[data-figure="effect"] .ledger-plan-value').textContent(), "—");
  await regionSwitch.getByRole("radio", { name: "Испания" }).click();
  await table.getByRole("columnheader", { name: "Что если" }).waitFor();
  assert.equal(await chart.locator(".ledger-line-compare").count(), 1);
  await body.getByRole("button", { name: "Сбросить", exact: true }).click();
  await table.getByRole("columnheader", { name: "Что если" }).waitFor({ state: "detached" });
  assert.deepEqual((await figures())[2].slice(1), ["—", "neutral"]);
  assert.equal(await chart.locator(".ledger-line-compare").count(), 0);
  await body.getByRole("radiogroup", { name: "Регион прогноза" }).getByRole("radio", { name: "Россия" }).click();
  const ru = body.getByRole("table", { name: "Прогноз по месяцам · Россия" });
  await ru.locator("tbody tr").first().waitFor();
  assert.equal(await text(ru.locator("tbody tr").first().locator("td").nth(2)), "нет данных");
  // No receipts data in Russia: no balance claimed, no dip announced.
  await body.getByText(/^Нет данных о поступлениях с дек 2026: остаток не считается/u).waitFor();
  // The rubles going to the exchange move Russia's balance: a column of its own, by the average.
  await ru.getByRole("columnheader", { name: "Обмен" }).waitFor();
  for (const width of [1163, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    assert.deepEqual(await breaks(".ledger-forecast-table"), [], `суммы рвутся · ${width}`);
    // The three figures stay on one line each: a seven-digit sum is not broken inside.
    assert.deepEqual(await body.locator(".ledger-plan-value").evaluateAll(nodes => nodes.filter(node =>
      node.getBoundingClientRect().height > parseFloat(getComputedStyle(node).lineHeight) * 1.5).map(node => node.textContent)), [], `цифры рвутся · ${width}`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  assert.equal(await text(ru.locator("tbody tr").nth(1).locator("td").nth(5)), "−120 000,00 ₽ · по среднему");

  // «IRPF» → «Модель 100»: both filings side by side; the owner's choice moves the main result.
  await openSection(page, "IRPF");
  await sectionShown(page, "IRPF");
  await body.getByRole("tab", { name: "Модель 100" }).click();
  const filing = body.getByRole("region", { name: "Индивидуальная / общая" });
  await filing.getByRole("table", { name: "Варианты подачи 2026" }).waitFor();
  assert.equal(await filing.getByRole("button", { name: "Общая (tributación conjunta)" }).getAttribute("aria-pressed"), "true");
  await shoot("filing", ".ledger-irpf");
  for (const width of [390, 1163]) {
    await page.setViewportSize({ width, height: 1000 });
    assert.deepEqual(await breaks(".ledger-filing-table"), [], `подписи рвутся · ${width}`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await filing.getByText(/по умолчанию, владелец его не подтверждал/u).waitFor();
  await filing.getByRole("button", { name: "Индивидуальная", exact: true }).click();
  await filing.getByRole("button", { name: "Индивидуальная", exact: true }).and(page.locator("[aria-pressed=true]")).waitFor();
  assert.deepEqual(errors, []);
});
