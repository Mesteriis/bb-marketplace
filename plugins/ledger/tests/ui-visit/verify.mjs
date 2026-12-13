// «С прошлого визита» (docs/specs/2026-12-13-ui-since-visit-design.md) on the native-workspace stand (variables:
// tests/native-workspace/README.md): the first opening of «Обзор» shows no card; the next morning the card tells what
// moved — the money on the accounts, the new operations — and stays the same through the visit; a row leads to where
// the figure lives; «Скрыть» folds it away until the next visit. The server's and the browser's clocks are moved
// together. 390, 1440 and 2560 px.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, openSection, sectionShown, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_VISIT_SHOTS;
const nb = " ";
const evening = "2026-12-12T18:00:00Z";
const sepa = (iban, bic) => ({ scheme: "sepa", iban, bic });

test("с прошлого визита: карточка изменений", { timeout: 240_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(evening) });
  const { bb, post, rpc, unlock } = await setup(t);
  const call = async (method, input = {}) => rpc(method, { token: await unlock(), ...input });
  const account = await call("accounts.create", { bank: "Banco A", holder: "Синтетический Владелец", country: "ES", purpose: "personal", kind: "current",
    currencies: ["EUR"], requisites: sepa("ES7921000813610123456789", "CAIXESBBXXX") });
  const balance = bb.storage.database().prepare("INSERT OR REPLACE INTO ledger_account_balances (account, currency, product, on_date, minor) VALUES (?, ?, ?, ?, ?)");
  const statement = async lines => {
    const content = ["id,date,amount,currency,description", ...lines].join("\n") + "\n";
    const preview = await call("accounts.previewImport", { id: account.id, format: "csv", content });
    await call("accounts.applyImport", { id: account.id, format: "csv", content, confirmation: preview.token });
  };
  await statement(["a1,2026-12-10,-10.00,EUR,Cafe"]);
  balance.run(account.id, "EUR", "", "2026-12-12", "100000");

  // The page enters by itself, as inside BB: a session ends in five minutes, and the visits are hours apart.
  // The stand has no receipts to count a forecast from: Spain's month ends are given, each month its own sum, so a
  // forecast that rolled a month on would show another sum for «the quarter's end».
  const monthEnd = month => String(100000 * (Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 24300));
  const forecasted = { rows: 0 };
  const respond = (method, value) => {
    if (method !== "forecast.view") return value;
    forecasted.rows = value.ES.base.rows.length;
    return { ...value, ES: { ...value.ES, base: { ...value.ES.base, rows: value.ES.base.rows.map(row => ({ ...row, endMinor: monthEnd(row.month), negative: false })) } } };
  };
  const { page, errors, calls } = await openLedger(t, { post, rpc, trusted: true, time: evening, respond, context: { timezoneId: "UTC" } }, workspacePath);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await sectionShown(page, "Обзор");
  const reads = method => calls.log.filter(row => row.method === method).length;
  const asked = async count => { for (let step = 0; step < 100 && reads("visits.open") < count; step++) await page.waitForTimeout(50); await page.waitForTimeout(300); assert.equal(reads("visits.open"), count); };
  const card = page.getByRole("region", { name: "С прошлого визита" });
  const rows = () => card.locator("li").evaluateAll(items => items.map(item => [item.dataset.tone, ...[...item.children].map(cell => cell.textContent)]));
  const reopen = async () => { await openSection(page, "Банковские счета"); await sectionShown(page, "Банковские счета"); await openSection(page, "Обзор"); await sectionShown(page, "Обзор"); };
  if (shots) await mkdir(shots, { recursive: true });
  const shot = async name => { if (shots) await page.screenshot({ path: resolve(shots, `${name}.png`) }); };

  // 1. The first opening: what the screen saw is kept, there is nothing to tell.
  await asked(1);
  assert.equal(await card.count(), 0);
  // Opened again twenty minutes later: the same visit, still nothing — whatever moved meanwhile.
  t.mock.timers.setTime(Date.parse("2026-12-12T18:20:00Z"));
  await page.clock.setFixedTime(new Date("2026-12-12T18:20:00Z"));
  balance.run(account.id, "EUR", "", "2026-12-12", "110000");
  await reopen();
  await asked(2);
  assert.equal(await card.count(), 0);

  // 2. The next morning: two operations came with a statement and the balance grew by 200,00 €.
  await statement(["a1,2026-12-10,-10.00,EUR,Cafe", "a2,2026-12-12,-50.00,EUR,Kiosko", "a3,2026-12-12,250.00,EUR,Abono"]);
  balance.run(account.id, "EUR", "", "2026-12-13", "130000");
  t.mock.timers.setTime(Date.parse("2026-12-13T08:00:00Z"));
  await page.clock.setFixedTime(new Date("2026-12-13T08:00:00Z"));
  await reopen();
  await asked(3);
  await card.getByText("Прошлый визит — вчера в 18:20", { exact: true }).waitFor();
  // The balance the last visit saw at its end was 1 100,00 € (18:20), not the first opening's 1 000,00 €.
  const told = [
    ["up", "Свободно · Испания", `+200,00${nb}€`, `было 1${nb}100,00${nb}€, стало 1${nb}300,00${nb}€`],
    ["up", "На счетах · Испания", `+200,00${nb}€`, `было 1${nb}100,00${nb}€, стало 1${nb}300,00${nb}€`],
    ["neutral", "Новые операции", "+2", "всего 3"],
  ];
  assert.deepEqual(await rows(), told);
  // The card stands between the bar and the figures, and nothing runs sideways.
  const placed = () => page.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    return { underBar: box(".ledger-since").top >= box(".ledger-summary-bar").bottom, aboveFigures: box(".ledger-since").bottom <= box(".ledger-summary-figures").top,
      sideways: document.documentElement.scrollWidth - innerWidth };
  });
  assert.deepEqual(await placed(), { underBar: true, aboveFigures: true, sideways: 0 });
  await shot("visit-1440");
  // The wide dashboard: the card has a row of its own above the tasks' strip and the three columns.
  await page.setViewportSize({ width: 2560, height: 1200 });
  await page.waitForTimeout(250);
  assert.deepEqual(await placed(), { underBar: true, aboveFigures: true, sideways: 0 });
  assert.deepEqual(await page.evaluate(() => {
    const since = document.querySelector(".ledger-since").getBoundingClientRect(), summary = document.querySelector(".ledger-summary").getBoundingClientRect();
    const tasks = document.querySelector(".ledger-attention").getBoundingClientRect();
    return { wide: Math.round(summary.width - since.width), aboveTasks: since.bottom <= tasks.top };
  }), { wide: 0, aboveTasks: true });
  await shot("visit-2560");
  await page.setViewportSize({ width: 390, height: 900 });
  await page.waitForTimeout(250);
  assert.deepEqual(await placed(), { underBar: true, aboveFigures: true, sideways: 0 });
  await shot("visit-390");
  await page.setViewportSize({ width: 1440, height: 1000 });

  // 3. Five minutes later, back from another section: the same visit and the same card — it is still compared with
  // yesterday's 18:20, though the screen was opened at 08:00 already.
  t.mock.timers.setTime(Date.parse("2026-12-13T08:05:00Z"));
  await page.clock.setFixedTime(new Date("2026-12-13T08:05:00Z"));
  await reopen();
  await asked(4);
  await card.getByText("Прошлый визит — вчера в 18:20", { exact: true }).waitFor();
  assert.deepEqual(await rows(), told);

  // 4. A row leads to where its figure lives.
  await card.getByRole("button", { name: "На счетах · Испания", exact: true }).click();
  await sectionShown(page, "Банковские счета");
  await openSection(page, "Обзор");
  await sectionShown(page, "Обзор");
  await asked(5);
  await card.getByRole("button", { name: "Новые операции", exact: true }).click();
  await sectionShown(page, "Личные финансы");
  await openSection(page, "Обзор");
  await sectionShown(page, "Обзор");
  await asked(6);

  // 5. «Скрыть» folds the card away at once and for the rest of the visit.
  assert.equal(reads("visits.dismiss"), 0);
  await card.getByRole("button", { name: "Скрыть", exact: true }).click();
  await card.waitFor({ state: "detached" });
  // The focus stays on the summary, not lost to the page.
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("ledger-summary")), true);
  for (let step = 0; step < 60 && reads("visits.dismiss") < 1; step++) await page.waitForTimeout(50);
  assert.equal(reads("visits.dismiss"), 1);
  await reopen();
  await asked(7);
  assert.equal(await card.count(), 0);

  // 6. The next visit is compared with what this one saw: nothing moved since — no card.
  t.mock.timers.setTime(Date.parse("2026-12-13T14:00:00Z"));
  await page.clock.setFixedTime(new Date("2026-12-13T14:00:00Z"));
  await reopen();
  await asked(8);
  assert.equal(await card.count(), 0);
  // And one more, after an operation came: the card is back, with today's time.
  await statement(["a1,2026-12-10,-10.00,EUR,Cafe", "a2,2026-12-12,-50.00,EUR,Kiosko", "a3,2026-12-12,250.00,EUR,Abono", "a4,2026-12-13,-5.00,EUR,Pan"]);
  t.mock.timers.setTime(Date.parse("2026-12-13T16:00:00Z"));
  await page.clock.setFixedTime(new Date("2026-12-13T16:00:00Z"));
  await reopen();
  await asked(9);
  await card.getByText("Прошлый визит — сегодня в 14:00", { exact: true }).waitFor();
  assert.deepEqual(await rows(), [["neutral", "Новые операции", "+1", "всего 4"]]);

  // 7. A new month: the forecast rolls a month on, and its new end is not told as a change of the old one.
  await card.getByRole("button", { name: "Скрыть", exact: true }).click();
  await card.waitFor({ state: "detached" });
  t.mock.timers.setTime(Date.parse("2027-01-01T09:00:00Z"));
  await page.clock.setFixedTime(new Date("2027-01-01T09:00:00Z"));
  await reopen();
  await asked(10);
  await page.waitForTimeout(300);
  assert.ok(forecasted.rows >= 3, "прогноз отдал строки квартала");
  const forecastRows = await card.count() ? (await rows()).filter(row => row[1].startsWith("Прогноз")) : [];
  assert.deepEqual(forecastRows, []);
  assert.deepEqual(errors, []);
});
