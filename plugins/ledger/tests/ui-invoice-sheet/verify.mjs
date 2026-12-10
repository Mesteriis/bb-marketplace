// «Новый счёт» in a side sheet against the real server, on the native-workspace stand (variables:
// tests/native-workspace/README.md): from «Обзор» a draft is made, previewed as a document, changed, issued and found in
// «Счета»; a second one is left a draft. Synthetic client. LEDGER_SHEET_SHOTS saves the screenshots.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_SHEET_SHOTS;
const nb = " ";

async function seed(rpc, token) {
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const { id: account } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current",
    currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX" } });
  for (const row of [
    { kind: "business", id: "biz", name: "Synthetic Autónomo", taxId: "X1234567L", address: "Calle Sintética 1, 46001 València" },
    { kind: "client", id: "acme", businessId: "biz", name: "Synthetic Corp", country: "US", taxId: "US000000000", taxKind: "non_eu_business", address: "1 Synthetic Street, Austin TX" },
    { kind: "contract", id: "acme", clientId: "acme", reference: "Services 2026", conversion: { kind: "none" } },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { clientId: "acme", contractId: "acme", contour: "autonomo", currency: "EUR", accountId: account });
  const series = { contractId: "acme", code: "ACME", lastBefore: { year: 2026, n: 0 } };
  await call("invoices.setSeries", { ...series, confirmation: (await call("invoices.previewSeries", series)).token });
  return call;
}

test("«Новый счёт»: черновик, предпросмотр, правка, выпуск и счёт в «Счетах»; второй остаётся черновиком", { timeout: 240_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-10T10:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = await seed(rpc, token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-10T10:00:00Z" }, workspacePath);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await sectionShown(page, "Обзор");
  const opener = page.locator("#body").getByRole("button", { name: "Новый счёт", exact: true });

  // The sheet opens over «Обзор»: a modal dialog at the right edge with the focus inside it.
  await opener.click();
  const sheet = page.getByRole("dialog", { name: "Новый счёт" });
  await sheet.waitFor();
  await sectionShown(page, "Обзор");
  assert.equal(await sheet.evaluate(node => node.contains(document.activeElement)), true, "фокус в панели");
  const box = await sheet.boundingBox();
  assert.deepEqual([Math.round(box.x + box.width), Math.round(box.height)], [1440, 1000], "панель у правого края на всю высоту");
  // The only contract of the autónomo contour is chosen; the day is today's; nothing is saved yet.
  await sheet.getByRole("combobox", { name: "Клиент / договор" }).waitFor();
  assert.deepEqual(await sheet.getByRole("combobox", { name: "Клиент / договор" }).locator("option:checked").allTextContents(), ["Synthetic Corp · Services 2026 · EUR"]);
  assert.equal(await sheet.getByRole("textbox", { name: "Дата выпуска" }).inputValue(), "10.12.2026");
  assert.equal((await call("invoices.list")).length, 0);
  if (shots) await page.screenshot({ path: resolve(shots, "sheet-form-1440.png") });

  // 120 h at 65,00 € is 7 800,00 €. «Предпросмотр» saves the draft and shows it as a document with the number to come.
  await sheet.getByRole("textbox", { name: "Описание строки 1" }).fill("Услуги по разработке ПО");
  await sheet.getByRole("textbox", { name: "Сумма" }).fill("7800,00");
  await sheet.getByRole("textbox", { name: "Количество" }).fill("120 h");
  await sheet.getByRole("textbox", { name: "Цена за единицу" }).fill("65,00");
  await sheet.getByRole("button", { name: "Предпросмотр", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "Предпросмотр счёта" });
  await preview.waitFor();
  await preview.getByText("Номер при выпуске: ACME/2026/1", { exact: true }).waitFor();
  await preview.getByText("Synthetic Corp · Services 2026 · EUR", { exact: true }).waitFor();
  assert.deepEqual(await preview.locator("tbody tr").evaluateAll(rows => rows.map(row => [...row.children].map(cell => cell.textContent))),
    [["Услуги по разработке ПО", "120 h", `65,00${nb}€`, `7${nb}800,00${nb}€`]]);
  assert.equal(await preview.locator(".ledger-sheet-total").textContent(), `7${nb}800,00${nb}€`);
  await preview.getByText("После выпуска реквизиты, строки и итог не меняются; исправление — только аннулированием.", { exact: true }).waitFor();
  let list = await call("invoices.list");
  assert.deepEqual(list.map(row => [row.state, row.totalMinor]), [["draft", "780000"]]);
  if (shots) await page.screenshot({ path: resolve(shots, "sheet-preview-1440.png") });

  // «Назад» returns to the fields of the same draft: a changed line updates it, no second draft appears.
  await preview.getByRole("button", { name: "Назад", exact: true }).click();
  await sheet.waitFor();
  assert.equal(await sheet.getByRole("textbox", { name: "Описание строки 1" }).inputValue(), "Услуги по разработке ПО");
  await sheet.getByRole("textbox", { name: "Сумма" }).fill("6500,00");
  await sheet.getByRole("textbox", { name: "Количество" }).fill("100 h");
  await sheet.getByRole("button", { name: "Предпросмотр", exact: true }).click();
  await preview.waitFor();
  assert.equal(await preview.locator(".ledger-sheet-total").textContent(), `6${nb}500,00${nb}€`);
  list = await call("invoices.list");
  assert.deepEqual(list.map(row => [row.state, row.totalMinor]), [["draft", "650000"]]);

  // «Выпустить счёт» issues it with the series' number; the sheet says so and leads to «Счета» of the contract.
  await preview.getByRole("button", { name: "Выпустить счёт", exact: true }).click();
  const done = page.getByRole("dialog", { name: "Счёт выпущен" });
  await done.getByRole("status").getByText("Счёт ACME/2026/1 выпущен.", { exact: true }).waitFor();
  list = await call("invoices.list");
  assert.deepEqual(list.map(row => [row.state, row.reference, row.totalMinor]), [["issued", "ACME/2026/1", "650000"]]);
  await done.getByRole("button", { name: "Открыть в «Счетах»", exact: true }).click();
  await done.waitFor({ state: "detached" });
  await sectionShown(page, "Счета");
  await page.locator("#body").getByText("ACME/2026/1", { exact: true }).first().waitFor();

  // A second invoice is left a draft: «Сохранить черновик» closes the sheet, the draft is in «Счета» (the screen reads anew).
  await page.locator("#body").getByRole("button", { name: "Новый счёт", exact: true }).first().click();
  await sheet.waitFor();
  await sheet.getByRole("textbox", { name: "Описание строки 1" }).fill("Поддержка");
  await sheet.getByRole("textbox", { name: "Сумма" }).fill("300,00");
  await sheet.getByRole("button", { name: "Предпросмотр", exact: true }).click();
  await preview.getByText("Номер при выпуске: ACME/2026/2", { exact: true }).waitFor();
  const issue = preview.getByRole("button", { name: "Выпустить счёт", exact: true });
  assert.equal(await issue.isDisabled(), false);

  // The client changes under the open preview (a business of the EU without NIF-IVA): the issue is refused, the
  // refusal stays in the sheet and the draft stays a draft.
  await call("registry.update", { kind: "client", id: "acme", businessId: "biz", name: "Synthetic Corp", country: "DE", taxKind: "eu_business",
    address: "Synthetische Straße 1, 10115 Berlin" });
  await issue.click();
  await preview.getByRole("alert").getByText("Предпросмотр выпуска устарел: посмотрите его снова.", { exact: true }).waitFor();
  list = await call("invoices.list");
  assert.deepEqual(list.map(row => row.state).sort(), ["draft", "issued"]);

  // A new preview of the same draft warns of the Spanish IVA: 21 % of 300,00 € is 63,00 €. The issue waits for the tick.
  await preview.getByRole("button", { name: "Назад", exact: true }).click();
  await sheet.getByRole("button", { name: "Предпросмотр", exact: true }).click();
  await preview.getByText("У клиента из ЕС нет NIF-IVA: счёт будет с испанским IVA 21 %.", { exact: true }).waitFor();
  assert.equal(await preview.getByRole("alert").count(), 0, "прежний отказ снят новым предпросмотром");
  assert.equal(await preview.locator(".ledger-sheet-total").textContent(), `363,00${nb}€`);
  assert.equal(await issue.isDisabled(), true);
  await preview.getByRole("checkbox", { name: "Выпустить с учётом предупреждений" }).check();
  assert.equal(await issue.isDisabled(), false);
  await preview.getByRole("button", { name: "Сохранить черновик", exact: true }).click();
  await preview.waitFor({ state: "detached" });
  list = await call("invoices.list");
  assert.deepEqual(list.map(row => row.state).sort(), ["draft", "issued"]);
  // The table of «Счета» under the sheet was read before the draft existed: it shows «Черновик» only if it read anew.
  await page.locator("#body").getByText("Черновик", { exact: true }).first().waitFor();

  // A sheet with typed fields asks before it closes: «Отмена» keeps the fields, «Закрыть без сохранения» drops them.
  await page.locator("#body").getByRole("button", { name: "Новый счёт", exact: true }).first().click();
  await sheet.waitFor();
  await sheet.getByRole("textbox", { name: "Описание строки 1" }).fill("Набрано и не сохранено");
  await page.keyboard.press("Escape");
  const ask = page.getByRole("dialog", { name: "Счёт не сохранён" });
  await ask.getByText("Введённые данные счёта не сохранены. Закрыть панель без сохранения?", { exact: true }).waitFor();
  await ask.getByRole("button", { name: "Отмена", exact: true }).click();
  await ask.waitFor({ state: "detached" });
  assert.equal(await sheet.getByRole("textbox", { name: "Описание строки 1" }).inputValue(), "Набрано и не сохранено");
  await sheet.getByRole("button", { name: "Закрыть", exact: true }).click();
  await ask.getByRole("button", { name: "Закрыть без сохранения", exact: true }).click();
  await sheet.waitFor({ state: "detached" });
  assert.equal((await call("invoices.list")).length, 2);

  // Escape closes a sheet that saved nothing and returns the focus to its button; a phone gets the whole width.
  await page.setViewportSize({ width: 390, height: 800 });
  const narrowOpener = page.getByRole("button", { name: "Новый счёт", exact: true }).first();
  await narrowOpener.click();
  await sheet.waitFor();
  assert.equal(Math.round((await sheet.boundingBox()).width), 390);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "горизонтальная прокрутка · 390");
  if (shots) await page.screenshot({ path: resolve(shots, "sheet-form-390.png") });
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "detached" });
  assert.equal(await narrowOpener.evaluate(node => node === document.activeElement), true, "фокус вернулся на кнопку");
  assert.equal((await call("invoices.list")).length, 2);
  assert.deepEqual(errors, []);
});
