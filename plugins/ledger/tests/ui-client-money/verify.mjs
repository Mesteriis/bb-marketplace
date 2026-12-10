// «Клиенты» with the client's money against the real server, on the native-workspace stand (variables:
// tests/native-workspace/README.md): the month's invoices in the list, the card's figures, the client's invoices and
// «Создать счёт». Synthetic clients. LEDGER_CLIENT_SHOTS saves the screenshots.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, sectionShown, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_CLIENT_SHOTS;
const nb = " ";

// Synthetic Corp: an invoice of 28.11 for 5 500,00 € paid on 02.12 (5 490,00 € came, the bank kept 10,00 €), one of
// 08.12 for 7 800,00 € not paid, a draft of 10.12 for 1 000,00 €. Vektor Systems: a contract and no invoice.
async function seed(rpc, token) {
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const { id: account } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current",
    currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX" } });
  for (const row of [
    { kind: "business", id: "biz", name: "Synthetic Autónomo", taxId: "X1234567L", address: "Calle Sintética 1, 46001 València" },
    { kind: "client", id: "acme", businessId: "biz", name: "Synthetic Corp", country: "US", taxId: "US000000000", taxKind: "non_eu_business", address: "1 Synthetic Street, Austin TX" },
    { kind: "contract", id: "acme", clientId: "acme", reference: "Services 2026", conversion: { kind: "none" } },
    { kind: "client", id: "vektor", businessId: "biz", name: "Vektor Systems", country: "US", taxId: "US000000001", taxKind: "non_eu_business", address: "2 Synthetic Street, Austin TX" },
    { kind: "contract", id: "vektor", clientId: "vektor", reference: "Fixed 2026", conversion: { kind: "none" } },
  ]) await call("registry.add", row);
  for (const id of ["acme", "vektor"]) await call("registry.setSettlement", { clientId: id, contractId: id, contour: "autonomo", currency: "EUR", accountId: account });
  const series = { contractId: "acme", code: "ACME", lastBefore: { year: 2026, n: 0 } };
  await call("invoices.setSeries", { ...series, confirmation: (await call("invoices.previewSeries", series)).token });
  const content = "id,date,amount,currency,description\nr1,2026-12-02,5490.00,EUR,Synthetic Corp payment\n";
  await call("accounts.applyImport", { id: account, format: "csv", content, confirmation: (await call("accounts.previewImport", { id: account, format: "csv", content })).token });
  const draft = async (issuedOn, minor) => (await call("invoices.createDraft", { requestId: crypto.randomUUID(), fields: { clientId: "acme", contractId: "acme", issuedOn,
    period: null, currency: "EUR", note: "", lines: [{ vat: "client", description: "Development", minor }] } })).id.slice("manual:".length);
  const issue = async (issuedOn, minor) => {
    const id = await draft(issuedOn, minor);
    return call("invoices.issue", { id, confirmation: (await call("invoices.previewIssue", { id })).token });
  };
  const paid = await issue("2026-11-28", "550000");
  await issue("2026-12-08", "780000");
  await draft("2026-12-10", "100000");
  const payment = { operation: { account, id: "r1" }, clientId: "acme", contractId: "acme", feeMinor: "1000", allocations: [{ invoiceId: paid.id, minor: "550000" }] };
  await call("settlements.applyPayment", { requestId: crypto.randomUUID(), ...payment, confirmation: (await call("settlements.previewPayment", payment)).token });
}

test("«Клиенты»: выставлено за месяц в списке, цифры и счета клиента в карточке, «Создать счёт»", { timeout: 180_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-10T10:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  await seed(rpc, await unlock());
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-10T10:00:00Z" }, workspacePath + "/clients");
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await sectionShown(page, "Клиенты");
  const body = page.locator("#body");

  // The list: what each client was invoiced in December; a client with no invoice of the month has a dash.
  const list = body.getByRole("region", { name: "Все клиенты" });
  await list.getByText("Сумма в строке — выставлено в декабре.", { exact: true }).waitFor();
  await list.getByText(`7${nb}800,00${nb}€`, { exact: true }).waitFor();
  assert.deepEqual(await list.locator("li").evaluateAll(rows => rows.map(row => [row.querySelector(".ledger-row-title").textContent, row.querySelector(".ledger-row-meta").textContent])),
    [["Synthetic Corp", `7${nb}800,00${nb}€`], ["Vektor Systems", "—"]]);

  // The card of Synthetic Corp: invoiced and received in December, the debt by the register, the latest invoices.
  await list.getByRole("button", { name: "Открыть клиента Synthetic Corp", exact: true }).click();
  const card = body.getByRole("region", { name: "Клиент Synthetic Corp", exact: true });
  const money = card.getByRole("region", { name: "Деньги клиента за месяц" });
  await money.waitFor();
  const figures = region => region.locator("dl > div").evaluateAll(nodes => nodes.map(node => [node.querySelector("dt").textContent, node.querySelector("dd").textContent]));
  assert.deepEqual(await figures(money), [["Выставлено в декабре", `7${nb}800,00${nb}€`], ["Получено в декабре", `5${nb}490,00${nb}€`]]);
  assert.deepEqual(await figures(card.getByRole("region", { name: "Взаиморасчёты клиента" })), [["Долг клиента · EUR", `7${nb}800,00${nb}€`]]);
  const invoices = card.getByRole("table", { name: "Счета клиента" });
  assert.deepEqual(await invoices.locator("tbody tr").evaluateAll(rows => rows.map(row => [...row.children].map(cell => cell.textContent))), [
    ["Черновик", "10.12.2026", "Черновик", `1${nb}000,00${nb}€`],
    ["ACME/2026/2", "08.12.2026", "Ждёт оплаты", `7${nb}800,00${nb}€`],
    ["ACME/2026/1", "28.11.2026", "Оплачен", `5${nb}500,00${nb}€`],
  ]);
  // The money stands above the requisites.
  assert.ok((await money.boundingBox()).y < (await card.locator('dl[aria-label="Реквизиты клиента"]').boundingBox()).y, "деньги выше реквизитов");
  if (shots) await page.screenshot({ path: resolve(shots, "client-1440.png"), fullPage: true });

  // Widths: nothing scrolls the page sideways.
  for (const width of [1163, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `горизонтальная прокрутка · ${width}`);
    if (shots) await page.screenshot({ path: resolve(shots, `client-${width}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 1100 });

  // «Создать счёт» opens the sheet with the client's contract, not the first of the list.
  await list.getByRole("button", { name: "Открыть клиента Vektor Systems", exact: true }).click();
  const vektor = body.getByRole("region", { name: "Клиент Vektor Systems", exact: true });
  await vektor.getByRole("region", { name: "Деньги клиента за месяц" }).waitFor();
  assert.deepEqual(await figures(vektor.getByRole("region", { name: "Деньги клиента за месяц" })), [["Выставлено в декабре", "—"], ["Получено в декабре", "—"]]);
  await vektor.getByText("У клиента пока нет счетов.", { exact: true }).waitFor();
  await vektor.getByRole("button", { name: "Создать счёт", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Новый счёт" });
  await sheet.getByRole("combobox", { name: "Клиент / договор" }).waitFor();
  assert.deepEqual(await sheet.getByRole("combobox", { name: "Клиент / договор" }).locator("option:checked").allTextContents(), ["Vektor Systems · Fixed 2026 · EUR"]);
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "detached" });

  // «Договоры» and «Все счета клиента» open the client's sections.
  await vektor.getByRole("button", { name: "Договоры", exact: true }).click();
  await sectionShown(page, "Договоры");
  await page.goBack();
  await sectionShown(page, "Клиенты");
  await list.getByRole("button", { name: "Открыть клиента Synthetic Corp", exact: true }).click();
  await card.getByRole("button", { name: "Все счета клиента", exact: true }).click();
  await sectionShown(page, "Счета");
  await body.getByText("ACME/2026/2", { exact: true }).first().waitFor();
  assert.deepEqual(errors, []);
});
