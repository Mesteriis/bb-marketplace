// Trusted BB keeps the owner's Ledger open: the client renews the session before it ends, enters again quietly after
// a plugin restart and says «Ledger переподключается…» while BB does not answer. Unsaved forms survive.
// Variables: tests/native-workspace/README.md.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openLedger } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";
import { civilDay } from "../../src/core/time/calendar.ts";

test("доверенный BB: сеанс не кончается, перезапуск плагина переживается тихо, форма не теряется", { timeout: 120_000 }, async t => {
  const { post, rpc } = await setup(t);
  const control = { lost: false, down: 0 };
  const { page, errors, calls } = await openLedger(t, { post, rpc, trusted: true, control, time: new Date().toISOString(), clock: "install" });
  // The browser's clock starts where the server's is: session ends are the server's times. The expense is dated in the
  // month the screen opens on: app-shell/context-bar.tsx defaultMonth, the registry's accounting zone (Europe/Moscow
  // when none is set) — a UTC date fails near a month's end (after 21:00 UTC on its last day).
  const month = civilDay(new Date(), "Europe/Moscow").slice(0, 7);
  const utc = new Date().toISOString().slice(0, 10);
  const today = utc.startsWith(month) ? utc : `${month}-01`;
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  await nav.getByRole("button", { name: "Расходы и компенсации", exact: true }).click();
  await page.getByText(/^За .* расходов нет\.$/).waitFor();
  const ended = page.getByText("Сеанс Ledger завершён.", { exact: true });
  // An unsaved form, then six minutes: the five-minute session has long ended on its own.
  await page.getByRole("button", { name: "Новый расход", exact: true }).click();
  const form = page.getByRole("form", { name: "Новый расход" });
  await form.getByLabel("Поставщик", { exact: true }).fill("Учебный поставщик");
  await form.getByLabel("Дата расхода", { exact: true }).fill(today);
  await form.getByLabel("База", { exact: true }).fill("10");
  await form.getByLabel("Основание", { exact: true }).fill("Учебная трата");
  const enters = calls.enters;
  await page.clock.fastForward("06:00");
  for (let i = 0; i < 50 && calls.enters <= enters; i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(await ended.count(), 0);
  assert.ok(calls.enters > enters, "сеанс продлён до истечения");
  assert.equal(await form.getByLabel("Поставщик", { exact: true }).inputValue(), "Учебный поставщик");
  // A plugin restart drops every session and BB does not answer twice: the form waits, a quiet line says why.
  control.lost = true;
  control.down = 2;
  await form.getByRole("button", { name: "Сохранить расход", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Ledger переподключается…" }).waitFor();
  await page.clock.runFor(5_000);
  await page.getByText("Расход сохранён.", { exact: true }).waitFor();
  assert.equal(await page.getByText("Ledger переподключается…", { exact: true }).count(), 0);
  assert.equal(await ended.count(), 0);
  // The save reached the server once the client entered again.
  assert.equal(calls.log.filter(call => call.method === "expenses.create" && call.input.expense.supplier === "Учебный поставщик").length, 2);
  assert.deepEqual(errors, []);
});
