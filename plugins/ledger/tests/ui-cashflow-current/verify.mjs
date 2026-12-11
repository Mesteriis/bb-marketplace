// The owner's word of 11.12.2026 («Конверты» showed the statements' old balances — «данные не корректные»), on the
// native-workspace stand (variables: tests/native-workspace/README.md), with the numbers of the owner's «Конверты» as
// synthetic data: B — statement 103,14 € of 02.12 plus ZenMoney's operations = 5 624,96 €, ZenMoney 5 290,08 € (расходится на
// 334,88 €); A — 1 526,79 € of 30.11 plus 3 909,24 € = 5 436,03 €, checked; C — EUR 19,00 € − 6,00 € = 13,00 €, USD «по
// ZenMoney» 0,00 $; N — no ZenMoney, 790,84 € of 05.12; the wallet's count 30 000,00 € of 04.12. «На счетах» 41 864,83 €, USD
// apart. «Деньги» (the region's list) and «Конверты» (the envelopes) at 1440 and 390 px. Synthetic data only.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";
import { fakeVault } from "../jira/fake.ts";
import { createFakeZenmoney, fakeApp, tx } from "../zenmoney/fake.ts";

const shots = process.env.LEDGER_CASHFLOW_SHOTS;
const nb = " ";
const sepa = (iban, bic) => ({ scheme: "sepa", iban, bic });

test("«Конверты» и «Деньги» на текущем остатке: «На счетах» 41 864,83 €, USD отдельно, подписи происхождения", { timeout: 240_000 }, async t => {
  // The server's day is the page's (11.12.2026), not the day the scenario happens to run on: the sync's day and what
  // counts as «устарел» are literals below.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-11T05:00:00Z") });
  const zm = createFakeZenmoney();
  zm.instrument({ id: 3, shortTitle: "EUR" });
  zm.instrument({ id: 1, shortTitle: "USD" });
  zm.account({ id: "zm-b", title: "Banco B", type: "checking", instrument: 3, balance: 5290.08 });
  zm.account({ id: "zm-a", title: "Banco A", type: "checking", instrument: 3, balance: 5436.03 });
  zm.account({ id: "zm-c-eur", title: "Banco C EUR", type: "checking", instrument: 3, balance: 13 });
  zm.account({ id: "zm-c-usd", title: "Banco C USD", type: "checking", instrument: 1, balance: 0 });
  t.mock.method(globalThis, "fetch", zm.fetch(globalThis.fetch.bind(globalThis)));
  const { bb, harness, post, rpc, unlock } = await setup(t);
  fakeVault(harness);
  const token = await unlock();
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const db = bb.storage.database();
  const owner = { holder: "Синтетический Владелец", country: "ES", purpose: "personal", kind: "current" };
  const b = await call("accounts.create", { ...owner, bank: "Banco B", currencies: ["EUR"], requisites: sepa("ES9121000418450200051332", "BBVAESMMXXX") });
  const a = await call("accounts.create", { ...owner, bank: "Banco A", currencies: ["EUR"], requisites: sepa("ES7921000813610123456789", "CAIXESBBXXX") });
  const c = await call("accounts.create", { ...owner, bank: "Banco C", currencies: ["EUR", "USD"], requisites: sepa("LT43325000012345678901", "REVOLT21") });
  const n = await call("accounts.create", { ...owner, bank: "Banco N", currencies: ["EUR"], requisites: sepa("ES4421000418450200099999", "BBVAESMMXXX") });
  const wallet = await call("accounts.create", { bank: "Наличные EUR", country: "ES", purpose: "personal", kind: "cash", currencies: ["EUR"] });
  const balance = db.prepare("INSERT OR REPLACE INTO ledger_account_balances (account, currency, product, on_date, minor) VALUES (?, ?, ?, ?, ?)");
  balance.run(b.id, "EUR", "", "2026-12-02", "10314");
  balance.run(a.id, "EUR", "", "2026-11-30", "152679");
  balance.run(c.id, "EUR", "Текущий", "2026-11-08", "1900");
  balance.run(n.id, "EUR", "", "2026-12-05", "79084");
  balance.run(wallet.id, "EUR", "cash", "2026-12-04", "3000000");
  await call("zenmoney.saveApp", { consumerKey: fakeApp.key, consumerSecret: fakeApp.secret });
  const { url } = await call("zenmoney.connect");
  assert.equal((await harness.behavior.fetchHttp("GET", `/zenmoney/callback${zm.authorize(url).search}`)).status, 200);
  await call("zenmoney.sync");
  for (const [zmAccount, account] of [["zm-b", b.id], ["zm-a", a.id], ["zm-c-eur", c.id], ["zm-c-usd", c.id]]) await call("zenmoney.map", { zmAccount, account });
  const on = (account, instrument) => ({ incomeAccount: account, outcomeAccount: account, incomeInstrument: instrument, outcomeInstrument: instrument });
  zm.transaction({ ...on("zm-b", 3), id: tx("1"), date: "2026-12-02", income: 0.14, outcome: 0, payee: "Interes" });
  zm.transaction({ ...on("zm-b", 3), id: tx("2"), date: "2026-12-02", income: 0, outcome: 5, payee: "Kiosko" });
  zm.transaction({ ...on("zm-b", 3), id: tx("3"), date: "2026-12-02", income: 0, outcome: 4.6, payee: "Panaderia" });
  zm.transaction({ ...on("zm-b", 3), id: tx("4"), date: "2026-12-05", income: 5531.28, outcome: 0, payee: "Nomina" });
  zm.transaction({ ...on("zm-a", 3), id: tx("5"), date: "2026-12-09", income: 3909.24, outcome: 0, payee: "Transferencia" });
  zm.transaction({ ...on("zm-c-eur", 3), id: tx("6"), date: "2026-11-10", income: 0, outcome: 6, payee: "Cafe" });
  await call("zenmoney.sync");
  await post("/owner/revoke", token);

  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-11T05:00:00Z" }, workspacePath + "/cashflow");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const spain = body.getByRole("region", { name: "Испания · EUR" });
  await spain.waitFor();
  if (shots) await mkdir(shots, { recursive: true });

  // «Конверты»: «На счетах» = 5 624,96 + 5 436,03 + 13,00 + 790,84 + 30 000,00; nothing promised in this stand, so «Свободно» = «На счетах».
  const figures = await spain.locator(".ledger-cashflow-envelope").evaluateAll(cards => cards.map(card =>
    [card.querySelector("h3").firstChild.textContent, card.querySelector(".ledger-cashflow-figure").textContent]));
  assert.deepEqual(figures.find(([title]) => title === "На счетах"), ["На счетах", `41${nb}864,83${nb}€`]);
  assert.deepEqual(figures.find(([title]) => title === "Свободно"), ["Свободно", `41${nb}864,83${nb}€`]);
  await spain.getByText(`Отдельно, не пересчитано: 0,00${nb}$`, { exact: true }).waitFor();

  // «Деньги»: each account's current balance, its day and origin; «устарел» nowhere (N's statement is 6 days old).
  const rows = await spain.locator("dl.ledger-cashflow-accounts > div").evaluateAll(items => items.map(item => [
    item.querySelector("dt")?.firstChild?.textContent ?? "", ...[...item.querySelectorAll("dt small")].map(node => node.textContent ?? ""),
    item.querySelector("dd")?.textContent ?? ""]));
  // A row's title is the account's: the bank and the masked number.
  const row = title => rows.find(cells => cells[0].split(" •• ")[0] === title) ?? [];
  assert.deepEqual(row("Banco B").slice(1), ["на 11.12.2026", `выписка 02.12 + 4 операции · расходится с ZenMoney на 334,88${nb}€`, `5${nb}624,96${nb}€`]);
  assert.deepEqual(row("Banco A").slice(1), ["на 11.12.2026", "выписка 30.11 + 1 операция", `5${nb}436,03${nb}€`]);
  assert.deepEqual(rows.filter(cells => cells[0].startsWith("Banco C ")).map(cells => cells.slice(1)), [
    ["на 11.12.2026", "выписка 08.11 + 1 операция", `13,00${nb}€`], ["на 11.12.2026", "по ZenMoney", `0,00${nb}$`]]);
  assert.deepEqual(row("Banco N").slice(1), ["на 05.12.2026", "выписка 05.12", `790,84${nb}€`]);
  assert.deepEqual(row("Наличные EUR").slice(1), ["на 04.12.2026", `30${nb}000,00${nb}€`]);
  assert.equal(await spain.getByText(/устарел/u).count(), 0);

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `горизонтальная прокрутка · ${width}`);
    if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `cashflow-current-${width}.png`) });
  }
  assert.deepEqual(errors, []);
});
