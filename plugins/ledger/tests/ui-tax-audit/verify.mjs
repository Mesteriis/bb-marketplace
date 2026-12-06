// The UI of the second queue (tax audit) in Chromium against the real server: the year's criterion of imputation, model 130
// casillas 06 and 13.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openLedger, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

async function enter(t, host, time) {
  const { page, errors } = await openLedger(t, { post: host.post, rpc: host.rpc, time }, workspacePath);
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  await body.getByRole("heading", { name: "Обзор", level: 1, exact: true }).waitFor();
  const go = async name => page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" }).getByRole("button", { name, exact: true }).click();
  return { page, errors, body, go };
}

test("IRPF → «Решения года»: критерий признания — «не задано» по умолчанию, «Начисление» сохраняется", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const host = await setup(t);
  const { body, go, errors } = await enter(t, host, "2026-12-03T10:00:00Z");
  await go("IRPF");
  const screen = body.getByRole("region", { name: "IRPF", exact: true });
  await screen.getByRole("tab", { name: "Решения года" }).click();
  const select = screen.getByRole("combobox", { name: "Критерий признания доходов" });
  assert.equal(await select.inputValue(), "");
  assert.equal(await select.locator("option:checked").innerText(), "Не задано — ждёт бухгалтера");
  await select.selectOption("accrual");
  const form = screen.getByRole("form", { name: "Решения 2026 года" });
  await form.getByRole("button", { name: "Сохранить решения" }).click();
  await form.getByText("Сохранено.").waitFor();
  const token = await host.unlock();
  assert.equal((await host.rpc("irpf.settings", { token, year: 2026 })).incomeCriterion, "accrual");
  assert.deepEqual(errors, []);
});

test("IRPF → «Решения года»: удержания II квартала 150 € и «деятельности не было» сохраняются и читаются обратно", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-07-05T10:00:00Z") });
  const host = await setup(t);
  const { page, body, go, errors } = await enter(t, host, "2026-07-05T10:00:00Z");
  await go("IRPF");
  const screen = body.getByRole("region", { name: "IRPF", exact: true });
  await screen.getByRole("tab", { name: "Решения года" }).click();
  const form = screen.getByRole("form", { name: "Решения 2026 года" });
  await form.getByRole("textbox", { name: "Удержания II квартала, €" }).fill("150");
  await form.getByRole("combobox", { name: "Доход деятельности 2025 года" }).selectOption("none");
  await form.getByRole("button", { name: "Сохранить решения" }).click();
  await form.getByText("Сохранено.").waitFor();
  if (process.env.LEDGER_SHOTS) await form.screenshot({ path: `${process.env.LEDGER_SHOTS}/decisions-130.png` });
  const token = await host.unlock();
  const saved = await host.rpc("irpf.settings", { token, year: 2026 });
  assert.deepEqual([saved.withholdingQuartersMinor, saved.previousNet], [["0", "15000", "0", "0"], { kind: "none" }]);
  assert.equal(await page.getByRole("combobox", { name: "Доход деятельности 2025 года" }).inputValue(), "none");
  assert.deepEqual(errors, []);
});

test("IRPF → «Решения года»: минимум по детям и уменьшение 20 % — «не задано» по умолчанию, выбор сохраняется", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const host = await setup(t);
  const { page, body, go, errors } = await enter(t, host, "2026-12-03T10:00:00Z");
  await go("IRPF");
  const screen = body.getByRole("region", { name: "IRPF", exact: true });
  await screen.getByRole("tab", { name: "Решения года" }).click();
  const form = screen.getByRole("form", { name: "Решения 2026 года" });
  const children = form.getByRole("combobox", { name: "Минимум по детям (ст. 58)" });
  const start = form.getByRole("combobox", { name: "Уменьшение 20 % при начале деятельности (ст. 32.3)" });
  assert.deepEqual([await children.inputValue(), await start.inputValue()], ["", ""]);
  await children.selectOption("yes");
  await start.selectOption("no");
  await form.getByRole("button", { name: "Сохранить решения" }).click();
  await form.getByText("Сохранено.").waitFor();
  if (process.env.LEDGER_SHOTS) await form.screenshot({ path: `${process.env.LEDGER_SHOTS}/decisions-family.png` });
  const token = await host.unlock();
  const saved = await host.rpc("irpf.settings", { token, year: 2026 });
  assert.deepEqual([saved.childrenMinimum, saved.startReduction], ["yes", "no"]);
  assert.equal(await page.getByRole("combobox", { name: "Минимум по детям (ст. 58)" }).inputValue(), "yes");
  assert.deepEqual(errors, []);
});

test("IRPF → основные средства: «Вид» — нематериальный сохраняется и показан в списке", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const host = await setup(t);
  const { body, go, errors } = await enter(t, host, "2026-12-03T10:00:00Z");
  await go("IRPF");
  const screen = body.getByRole("region", { name: "IRPF", exact: true });
  await screen.getByRole("tab", { name: /Основные средства/u }).click();
  await screen.getByRole("button", { name: "Добавить вручную" }).click();
  const form = body.getByRole("form", { name: "Новое основное средство" });
  await form.getByRole("textbox", { name: "Что это" }).fill("Лицензия (бессрочная)");
  await form.getByLabel("Дата ввода", { exact: true }).fill("01.07.2026");
  await form.getByRole("textbox", { name: "Стоимость, €" }).fill("300");
  await form.getByRole("combobox", { name: "Вид" }).selectOption("intangible");
  await form.getByRole("button", { name: "Показать эффект" }).click();
  await form.getByRole("button", { name: "Добавить в реестр" }).click();
  await screen.getByText(/нематериальный/u).first().waitFor();
  const token = await host.unlock();
  const view = await host.rpc("irpf.deductions", { token, year: 2026 });
  assert.deepEqual(view.depreciation.map(row => [row.asset.intangible, row.yearMinor]), [[true, "3932"]]);
  assert.deepEqual(errors, []);
});

test("IRPF → «Решения года»: оплата модели 100 — «не задано» по умолчанию, «Целиком» сохраняется", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const host = await setup(t);
  const { body, go, errors } = await enter(t, host, "2026-12-03T10:00:00Z");
  await go("IRPF");
  const screen = body.getByRole("region", { name: "IRPF", exact: true });
  await screen.getByRole("tab", { name: "Решения года" }).click();
  const form = screen.getByRole("form", { name: "Решения 2026 года" });
  const payment = form.getByRole("combobox", { name: "Оплата модели 100 (ст. 62.2 RIRPF)" });
  assert.equal(await payment.inputValue(), "");
  await payment.selectOption("whole");
  await form.getByRole("button", { name: "Сохранить решения" }).click();
  await form.getByText("Сохранено.").waitFor();
  const token = await host.unlock();
  assert.equal((await host.rpc("irpf.settings", { token, year: 2026 })).annualPayment, "whole");
  assert.deepEqual(errors, []);
});

test("Налоги Испании → «Чего Ledger не считает»: семь строк со ссылками AEAT в новой вкладке, без сумм", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const host = await setup(t);
  const { body, go, errors } = await enter(t, host, "2026-12-03T10:00:00Z");
  await go("Налоги Испании");
  const block = body.getByRole("region", { name: "Чего Ledger не считает" });
  await block.getByText("Чего Ledger не считает — проверить с бухгалтером").click();
  const rows = block.locator("li[data-model]");
  assert.deepEqual(await rows.evaluateAll(list => list.map(row => row.dataset.model)),
    ["111 / 190", "115 / 180", "347", "390", "036", "720 / 721", "Libros registro"]);
  const modelo720 = block.getByRole("link", { name: "Модель 720" });
  assert.equal(await modelo720.getAttribute("href"), "https://sede.agenciatributaria.gob.es/Sede/procedimientoini/GI34.shtml");
  assert.equal(await modelo720.getAttribute("target"), "_blank");
  assert.equal(await modelo720.getAttribute("rel"), "noreferrer noopener");
  assert.equal(await block.getByRole("link").count(), 10);
  assert.doesNotMatch(await block.innerText(), /€/u);
  assert.deepEqual(errors, []);
});
