// «Цели», «Прогноз» и «Индивидуальная / общая» against the real server: a goal with its computed contribution, a new
// goal through the dialog, the allocation of a shared account, the 12-month table with a dip and its sources, a «что
// если» beside the base that saves nothing, the plan line on «Обзор» and both filings of model 100 side by side.
// 1440 and 390 px, light and dark. Run with the native-workspace stand variables; LEDGER_PLAN_SHOTS saves screenshots.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_PLAN_SHOTS;
const nb = " ";
const allowedFontSizes = [11, 12, 13, 15, 20, 22];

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
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-04T09:00:00Z" }, workspacePath);
  await page.addStyleTag({ content: ":root { --success: #1f8a5b; --warning: #b26b00; --destructive: #c4314b; }" +
    ":root.dark { --success: #4cc38a; --warning: #f0b357; --destructive: #ff6b81; }" });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  const text = async locator => (await locator.innerText()).replace(/\s+/gu, " ").trim();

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

  // «Обзор»: the nearest goal and the first dip under the month's budget.
  await body.getByRole("heading", { name: "Обзор", level: 1, exact: true }).waitFor();
  const card = body.getByRole("region", { name: "Бюджет месяца" });
  const plan = card.locator(".ledger-budget-card-plan");
  await plan.first().waitFor();
  assert.match(await text(plan.first()), /^цель «Машина»: 1\s500,00\s€ из 6\s000,00\s€ к 30\.06\.2027 · (идёт по плану|отстаёт) · провал с /u);
  await card.getByRole("button", { name: "Открыть бюджет" }).click();
  await body.getByRole("heading", { name: "Бюджет", level: 1, exact: true }).waitFor();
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

  // «Прогноз»: 12 months, the dip marked, the sources of a month, «что если» beside the base.
  await tabs.getByRole("tab", { name: "Прогноз" }).click();
  const table = body.getByRole("table", { name: "Прогноз по месяцам · Испания" });
  await table.locator("tbody tr").first().waitFor();
  assert.equal(await table.locator("tbody tr").count(), 12);
  assert.equal(await text(table.locator("tbody tr").first().locator("td").first()), "дек 2026");
  const region = body.getByRole("region", { name: "Прогноз · Испания" });
  assert.match(await text(region.getByRole("status").first()), /^Провал с /u);
  await table.getByRole("button", { name: "Источники: янв 2027" }).click();
  const sources = body.getByRole("definition").filter({ hasText: "" });
  assert.ok(sources);
  await body.getByLabel("Источники · янв 2027").getByText(/Среднее поступлений за 09\.2026–11\.2026/u).waitFor();
  await body.getByLabel("Источники · янв 2027").getByText(/Аренда квартиры/u).waitFor();
  await shoot("forecast", ".ledger-budget");
  await body.getByText("Что если", { exact: true }).click();
  await body.getByRole("combobox", { name: "Поступления" }).selectOption({ label: "Изменить на %" });
  await body.getByRole("textbox", { name: "Процент, ±" }).fill("50");
  await body.getByRole("button", { name: "Посчитать", exact: true }).click();
  await table.getByRole("columnheader", { name: "Что если" }).waitFor();
  await shoot("scenario", ".ledger-budget");
  await body.getByRole("button", { name: "Сбросить", exact: true }).click();
  await table.getByRole("columnheader", { name: "Что если" }).waitFor({ state: "detached" });
  await body.getByRole("button", { name: "Россия · RUB" }).click();
  const ru = body.getByRole("table", { name: "Прогноз по месяцам · Россия" });
  await ru.locator("tbody tr").first().waitFor();
  assert.equal(await text(ru.locator("tbody tr").first().locator("td").nth(2)), "нет данных");
  // The rubles going to the exchange move Russia's balance: a column of its own, by the average.
  await ru.getByRole("columnheader", { name: "Обмен" }).waitFor();
  assert.equal(await text(ru.locator("tbody tr").nth(1).locator("td").nth(5)), "−120 000,00 ₽ · по среднему");

  // «IRPF» → «Модель 100»: both filings side by side; the owner's choice moves the main result.
  await nav.getByRole("button", { name: "IRPF", exact: true }).click();
  await body.getByRole("heading", { name: "IRPF", level: 1, exact: true }).waitFor();
  await body.getByRole("tab", { name: "Модель 100" }).click();
  const filing = body.getByRole("region", { name: "Индивидуальная / общая" });
  await filing.getByRole("table", { name: "Варианты подачи 2026" }).waitFor();
  assert.equal(await filing.getByRole("button", { name: "Общая (tributación conjunta)" }).getAttribute("aria-pressed"), "true");
  await shoot("filing", ".ledger-irpf");
  await filing.getByRole("button", { name: "Индивидуальная", exact: true }).click();
  await filing.getByRole("button", { name: "Индивидуальная", exact: true }).and(page.locator("[aria-pressed=true]")).waitFor();
  assert.deepEqual(errors, []);
});
