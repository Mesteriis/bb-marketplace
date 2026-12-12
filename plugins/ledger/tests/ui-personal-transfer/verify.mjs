// Small slice 16.2 (review, item 2) in «Личные финансы» against the real server: a side of a transfer the owner confirmed
// between two own accounts has «Разметить»; its panel offers «Обмен» only (no category sent), the label puts it into the
// month's exchange, «Сбросить» gives the transfer back. 1280 and 390 px. Run with the native-workspace stand variables
// (tests/native-workspace/README.md); LEDGER_PERSONAL_SHOTS saves screenshots into that directory. Synthetic data.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, openSection } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_PERSONAL_SHOTS;

test("личные финансы: «обмен» на подтверждённом переводе ставится и снимается с экрана", { timeout: 240_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T05:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const bbva = (await call("accounts.create", { bank: "BBVA", holder: "Синтетический Владелец", country: "ES", purpose: "personal",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } })).id;
  const revolut = (await call("accounts.create", { bank: "Revolut", holder: "Синтетический Владелец", country: "LT", purpose: "personal",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "LT43325000012345678901", bic: "REVOLT21" } })).id;
  const load = async (id, line) => {
    const content = ["id,date,amount,currency,description", line].join("\n") + "\n";
    const preview = await call("accounts.previewImport", { id, format: "csv", content });
    await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  };
  await load(bbva, "o1,2026-11-20,-500.00,EUR,Traspaso a Revolut sintetico");
  await load(revolut, "i1,2026-11-20,500.00,EUR,Top-up from BBVA sintetico");
  const from = { account: bbva, id: "o1" };
  const to = { account: revolut, id: "i1" };
  await call("accounts.confirmTransfer", { from, to });
  const exchange = async () => (await call("budget.month", { month: "2026-11" })).ES.exchange;
  assert.deepEqual(await exchange(), { currency: "EUR", outMinor: "0", inMinor: "0", count: 0 });
  await post("/owner/revoke", token);

  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-03T05:00:00Z" }, workspacePath);
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  await openSection(page, "Личные финансы");
  const table = body.getByRole("table", { name: "Операции всех счетов" });
  await table.waitFor();
  if (shots) await mkdir(shots, { recursive: true });
  const sphere = async () => (await table.locator("tbody tr:not(.ledger-table-detail)").filter({ hasText: "Top-up from BBVA" })
    .locator("td").nth(5).innerText()).split("\n").map(part => part.trim());
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    // The incoming side: a transfer, no checkbox for the batch, «Разметить» there.
    assert.equal(await table.getByRole("checkbox", { name: /^Выбрать операцию 20\.11\.2026 Top-up/u }).count(), 0);
    await table.getByRole("button", { name: /^Разметить операцию 20\.11\.2026 Top-up/u }).click();
    const panel = table.getByRole("group", { name: "Разметка стороны перевода" });
    await panel.getByText("Перевод между своими счетами: не доход и не расход. Если это обмен валюты, отметьте его — он войдёт в обмен месяца.", { exact: true }).waitFor();
    assert.deepEqual(await panel.getByRole("button").allInnerTexts(), ["Обмен"]);
    assert.equal(await panel.getByRole("combobox").count(), 0);
    if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `personal-transfer-panel-${width}.png`) });
    await panel.getByRole("button", { name: "Обмен", exact: true }).click();
    await panel.waitFor({ state: "detached" });
    assert.deepEqual(await sphere(), ["Обмен валюты", "размечено вручную"]);
    // Labelled: the panel offers its reset only.
    await table.getByRole("button", { name: /^Разметить операцию 20\.11\.2026 Top-up/u }).click();
    await panel.getByText("Сторона перевода между своими счетами, отмечена как обмен валюты владельцем.", { exact: true }).waitFor();
    assert.deepEqual(await panel.getByRole("button").allInnerTexts(), ["Сбросить"]);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(overflow <= 0, `горизонтальная прокрутка ${overflow}px · ${width}`);
    if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `personal-transfer-exchange-${width}.png`) });
    await panel.getByRole("button", { name: "Сбросить", exact: true }).click();
    await panel.waitFor({ state: "detached" });
    assert.deepEqual(await sphere(), ["Перевод между своими", "подтверждённый перевод"]);
  }
  assert.deepEqual(errors, []);
  // The server's own word after the screen: labelled once more and left so — the month's exchange counts it.
  await table.getByRole("button", { name: /^Разметить операцию 20\.11\.2026 Top-up/u }).click();
  await table.getByRole("group", { name: "Разметка стороны перевода" }).getByRole("button", { name: "Обмен", exact: true }).click();
  await table.getByRole("group", { name: "Разметка стороны перевода" }).waitFor({ state: "detached" });
  await post("/owner/revoke", "A".repeat(43)).catch(() => undefined);
  const again = await unlock();
  assert.deepEqual((await rpc("budget.month", { token: again, month: "2026-11" })).ES.exchange, { currency: "EUR", outMinor: "0", inMinor: "50000", count: 1 });
});
