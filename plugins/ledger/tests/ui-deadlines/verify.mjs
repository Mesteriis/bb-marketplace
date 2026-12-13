// «Сроки» (docs/specs/2026-12-13-ui-deadlines-design.md) on the native-workspace stand (variables:
// tests/native-workspace/README.md): Inbox's section lists the next thirty days by day, overdue first; a row leads to
// where it is handled; a source that fails says so and hides nothing else. The sources' answers are the stand's
// (`respond`): the server's own reads are checked in their tests. 1440 and 390 px.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openLedger, openSection, sectionShown, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const nb = " ";
const now = "2026-12-13T10:00:00Z";

test("сроки на 30 дней", { timeout: 240_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  const { post, rpc } = await setup(t);
  const stand = { radarFails: false };
  const respond = (method, value) => {
    if (method === "cashflow.view") return { ...value, today: "2026-12-13", taxTarget: { ...value.taxTarget, year: 2026,
      quarters: value.taxTarget.quarters.map(row => row.quarter === 4 ? { ...row, dueOn: "2027-01-20", state: "accruing", unpaidMinor: "45000" } : { ...row, state: "paid", unpaidMinor: "0" }),
      carryover: [{ year: 2025, quarter: 4, dueOn: "2026-01-30", unpaidMinor: "12000" }] } };
    if (method === "subscriptions.forecast") return { ...value, payments: [
      { subscriptionId: "s1", title: "Synthetic Cloud", date: "2026-12-15", minor: "1999", currency: "EUR", region: "ES", sphere: "personal", state: "active", reimbursedBy: null },
      { subscriptionId: "s2", title: "Синтетический сервис", date: "2026-12-20", minor: "29900", currency: "RUB", region: "RU", sphere: "personal", state: "maybe_cancelled", reimbursedBy: null }] };
    if (method === "radar.summary") return { ...value, header: { ...value.header, deadlines: [{ on: "2027-01-01", what: "effect", id: "r1", title: "Новый порог IVA" }] } };
    return value;
  };
  const fail = method => method === "radar.summary" && stand.radarFails ? { code: "not_found", message: "not found" } : undefined;
  const { page, errors } = await openLedger(t, { post, rpc, trusted: true, time: now, respond, fail }, workspacePath);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openSection(page, "Сроки");
  await sectionShown(page, "Сроки");
  const days = () => page.locator(".ledger-deadlines-day").evaluateAll(sections => sections.map(section => [section.querySelector("h3").textContent,
    ...[...section.querySelectorAll("li")].map(row => [row.querySelector("strong").textContent, row.querySelector(".ledger-deadlines-value")?.textContent ?? ""])]));

  // 1. By day, overdue first; each sum in its own currency; beyond thirty days — nothing (the quarter of 20.01).
  await page.getByRole("region", { name: "Срок прошёл" }).waitFor();
  assert.deepEqual(await days(), [
    ["Срок прошёл", ["Модель 130 · IV квартал 2025", `120,00${nb}€`]],
    ["вт, 15.12.2026 · через 2 дня", ["Synthetic Cloud", `19,99${nb}€`]],
    ["вс, 20.12.2026 · через 7 дней", ["Синтетический сервис", `299,00${nb}₽`]],
    ["пт, 01.01.2027 · через 19 дней", ["Новый порог IVA", ""]],
  ]);

  // 2. A row leads to where it is handled.
  await page.getByRole("button", { name: /Synthetic Cloud/u }).click();
  await sectionShown(page, "Подписки");
  await openSection(page, "Сроки");
  await page.getByRole("button", { name: /Модель 130/u }).click();
  await sectionShown(page, "Налоговое планирование");

  // 3. A source that fails says so; the others stay, «Повторить» reads it again.
  stand.radarFails = true;
  await openSection(page, "Сроки");
  await page.getByRole("alert").getByText("Не прочитано: радар — Запрошенные данные Ledger не найдены.", { exact: true }).waitFor();
  assert.equal((await days()).length, 3);
  stand.radarFails = false;
  await page.getByRole("button", { name: "Повторить", exact: true }).click();
  await page.getByRole("region", { name: "пт, 01.01.2027 · через 19 дней" }).waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);

  // 4. A narrow pane: nothing runs sideways.
  await page.setViewportSize({ width: 390, height: 900 });
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  assert.deepEqual(errors, []);
});
