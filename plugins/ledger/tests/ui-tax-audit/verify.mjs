// The UI of the second queue (tax audit) in Chromium against the real server: the year's criterion of imputation.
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
