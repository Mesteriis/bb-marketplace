// «Закрытие месяца» as one guided path against the real server: the meeting step follows the month's queue.
// Run with the native-workspace stand variables (see tests/native-workspace/README.md); LEDGER_CLOSE_SHOTS saves screenshots.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, openSection, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_CLOSE_SHOTS;
const meeting = "uid-close#2026-11-10T10:00:00.000Z";
const free = "uid-free#2026-11-11T10:00:00.000Z";
const foreign = "uid-foreign#2026-11-12T10:00:00.000Z";

async function seed(bb, rpc, token) {
  for (const row of [
    { kind: "business", id: "biz", name: "Компания проверки" },
    { kind: "client", id: "client", businessId: "biz", name: "Клиент проверки" },
    { kind: "contract", id: "direct", clientId: "client", reference: "Договор проверки", conversion: { kind: "none" } },
    { kind: "contractVersion", id: "direct-v1", contractId: "direct", version: 1, startsOn: "2026-11-01", source: "Учебные условия" },
    { kind: "project", id: "project", clientId: "client", name: "Проект проверки" },
    { kind: "rate", id: "rate", contractId: "direct", projectId: "project", minor: "4500", currency: "EUR", unit: "hour",
      source: "Учебная ставка", startsOn: "2026-11-01", endsBefore: null },
    { kind: "client", id: "other-client", businessId: "biz", name: "Другой клиент" },
    { kind: "contract", id: "other", clientId: "other-client", reference: "Другой договор" },
    { kind: "project", id: "other-project", clientId: "other-client", name: "Другой проект" },
    { kind: "rate", id: "other-rate", contractId: "other", projectId: "other-project", minor: "5000", currency: "EUR", unit: "hour",
      source: "Учебная ставка", startsOn: "2026-11-01", endsBefore: null },
  ]) await rpc("registry.add", { token, ...row });
  await rpc("registry.setSettlement", { token, clientId: "client", contractId: "direct", contour: "autonomo", currency: "EUR", accountId: "Учебный счёт" });
  const { createTimeStore } = await import("../../src/adapters/bb/time/store.ts");
  const db = bb.storage.database();
  createTimeStore(db).insert({
    id: "worklog", source: "manual", sourceId: null, state: "submitted", remoteId: null,
    target: { projectId: "project", contractId: "direct", taskId: "local-task", jira: null },
    startedAt: "2026-11-12T08:00:00Z", seconds: 7200, comment: "",
  });
  // Three finished meetings: one bound to this contract's task (it holds the close), one without a task
  // (information only) and a ready recorded meeting of another contract (it does not concern this close).
  const event = db.prepare(`INSERT INTO ledger_meeting_events (key, series, title, starts_at, ends_at, meeting_id, seen_at, removed)
    VALUES (?, NULL, ?, ?, ?, ?, ?, 0)`);
  const at = (day, hour) => Date.parse(`2026-11-${day}T${String(hour).padStart(2, "0")}:00:00Z`);
  event.run(meeting, "Учебная встреча", at(10, 10), at(10, 10) + 1_800_000, null, at(10, 9));
  event.run(free, "Личное событие", at(11, 10), at(11, 10) + 1_800_000, null, at(11, 9));
  event.run(foreign, "Чужая встреча", at(12, 10), at(12, 10) + 1_800_000, "rec-foreign", at(12, 9));
  db.prepare("INSERT INTO ledger_meeting_recordings VALUES (?, ?, ?, ?, ?)")
    .run("rec-foreign", foreign, at(12, 10), at(12, 10) + 1_500_000, 1500);
  const bind = db.prepare("INSERT INTO ledger_meeting_bindings VALUES ('meeting', ?, ?, ?, ?)");
  bind.run(meeting, "local-task", "project", "direct");
  bind.run(foreign, "other-task", "other-project", "other");
}

test("закрытие месяца: ведомый путь, встречи держат шаг, расчёт и закрытие", { timeout: 180_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-02T10:00:00Z") });
  const { bb, post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(bb, rpc, token);
  await post("/owner/revoke", token);
  const { page, errors, calls } = await openLedger(t, { post, rpc, time: "2026-12-02T10:00:00Z" }, `${workspacePath}/close`);
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const path = body.getByRole("list", { name: /^Закрытие месяца/ });
  const steps = () => path.locator(":scope > li").evaluateAll(items => items.map(item =>
    [item.querySelector(".ledger-step-label").firstChild.textContent, item.dataset.state,
      item.querySelector(".ledger-step-detail")?.textContent ?? ""]));
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  const go = async section => {
    await openSection(page, section);
    await sectionShown(page, section);
  };

  // November is over on the stand's clock; the bar opens on December.
  const bar = page.getByRole("region", { name: "Контекст расчётов" });
  await bar.getByText("Декабрь 2026", { exact: true }).waitFor();
  await bar.getByRole("button", { name: "Предыдущий месяц" }).click();
  await bar.getByText("Ноябрь 2026", { exact: true }).waitFor();

  // The unsettled meeting keeps «Встречи разобраны» current; the calculation waits behind it.
  await path.getByText("Встреч без решения: 1 · без задачи: 1, закрытию не мешают", { exact: true }).waitFor();
  await path.getByText("Расчёт в валюте договора, курс не нужен.", { exact: true }).waitFor();
  assert.deepEqual(await steps(), [
    ["Время собрано", "done", "Все записи месяца отправлены."],
    ["Встречи разобраны", "active", "Встреч без решения: 1 · без задачи: 1, закрытию не мешают"],
    ["Курс подтверждён", "done", "Расчёт в валюте договора, курс не нужен."],
    ["Расчёт", "waiting", "Проверьте часы и суммы по проектам и подтвердите расчёт."],
    ["Закрыт", "waiting", "Месяц ещё не закрыт."],
  ]);
  assert.equal(await body.getByRole("checkbox", { name: "Подтверждаю сумму расчёта" }).count(), 0);
  assert.equal(await body.getByRole("button", { name: "Подтвердить сумму" }).count(), 0);
  for (const width of [1440, 390]) for (const theme of ["light", "dark"]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `ширина ${width} ${theme}`);
    if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `close-meetings-${width}-${theme}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));

  // The step's action opens the meeting queue.
  await path.getByRole("button", { name: "Разобрать встречи", exact: true }).click();
  await body.getByRole("tablist", { name: "Время и встречи" }).waitFor();
  // The guided path lands on the queue itself, not on the records.
  assert.equal(await body.getByRole("tab", { name: /^Встречи/ }).getAttribute("aria-selected"), "true");
  await body.getByRole("table", { name: "Встречи за месяц" }).waitFor();

  // A skipped meeting no longer blocks: the calculation is the current step with the table by project.
  await body.getByRole("tab", { name: /^Встречи/ }).click();
  await body.getByRole("button", { name: "Пропустить: Учебная встреча", exact: true }).click();
  await body.getByText("Встреча пропущена.", { exact: true }).waitFor();
  await go("Закрытие месяца");
  // The other contract's ready meeting and the meeting without a task leave the step done.
  await path.getByText("Все встречи месяца разобраны · без задачи: 1, закрытию не мешают", { exact: true }).waitFor();
  // The rate and the calculation load after the meetings' line (under load later): wait for the calculation's own state.
  await path.locator(":scope > li[data-state='active']").filter({ hasText: "Расчёт" }).waitFor();
  assert.deepEqual((await steps()).map(([label, state]) => [label, state]), [
    ["Время собрано", "done"], ["Встречи разобраны", "done"], ["Курс подтверждён", "done"], ["Расчёт", "active"], ["Закрыт", "waiting"],
  ]);
  const table = path.getByRole("table", { name: "Расчёт за 2026-11" });
  assert.deepEqual(await table.locator("thead th").allTextContents(), ["Проект", "Часы", "Ставка", "Сумма, €"]);
  assert.deepEqual(await table.locator("tbody").first().locator("td").allTextContents(), ["Проект проверки", "2 ч", "45,00 €/ч", "90,00"]);
  assert.deepEqual(await table.locator("tbody").nth(1).locator("tr:not(.ledger-table-group)").evaluateAll(rows =>
    rows.map(row => [...row.cells].map(cell => cell.textContent))),
  [["Итого за работы", "", "", "90,00"], ["Компенсации", "", "", "0,00"], ["К оплате", "", "", "90,00"]]);
  for (const width of [1440, 390]) for (const theme of ["light", "dark"]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `ширина ${width} ${theme}`);
    // One primary action on the screen: «Подтвердить сумму».
    // One primary action on the screen; «Новый счёт» of the top bar belongs to the shell.
    assert.deepEqual(await body.locator("main").locator('.ledger-button[data-rank="primary"]').allTextContents(), ["Подтвердить сумму"]);
    if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `close-calculation-${width}-${theme}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));

  // Confirming closes the month; the last step leads to the invoices.
  const confirm = body.getByRole("button", { name: "Подтвердить сумму", exact: true });
  assert.equal(await confirm.isDisabled(), true);
  await body.getByRole("checkbox", { name: "Подтверждаю сумму расчёта" }).check();
  await confirm.click();
  await path.getByText("Месяц закрыт · версия 1", { exact: true }).waitFor();
  assert.deepEqual((await steps()).map(([, state]) => state), ["done", "done", "done", "done", "done"]);
  const close = calls.log.filter(call => call.method === "billing.close").map(call => ({ contractId: call.input.contractId, month: call.input.month }));
  assert.deepEqual(close, [{ contractId: "direct", month: "2026-11" }]);
  if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, "close-closed-1440-light.png") });
  await path.getByRole("button", { name: "Перейти к счетам", exact: true }).click();
  await sectionShown(page, "Счета");
  assert.deepEqual(errors, []);
});
