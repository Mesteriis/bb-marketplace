// The current balance on «Банковские счета» (owner's decision of 11.12.2026), on the native-workspace stand (variables:
// tests/native-workspace/README.md). Case B — the statement plus ZenMoney's operations after it, three of them on the
// statement's day, checked; E — a credit card, its debt, nothing after the statement; F — an account only ZenMoney knew, made
// by the sync, «по ZenMoney»; «расходится» — statement 100,00 + 10,00, ZenMoney 111,00; a ZenMoney account the owner called
// «чужой» — «Только в ZenMoney» with «Привязать в ZenMoney». 1440 and 390 px without horizontal scrolling. Synthetic data only.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, openSection, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";
import { fakeVault } from "../jira/fake.ts";
import { createFakeZenmoney, fakeApp, tx } from "../zenmoney/fake.ts";

const shots = process.env.LEDGER_ACCOUNTS_SHOTS;
const nb = "\u00a0";
const ruBank = { scheme: "ru", account: "40817810400000001234", bik: "044525999", correspondentAccount: "30101810600000000999",
  inn: "7700000000", kpp: "770001001", bankName: "АО «Синтетический банк»" };

test("текущий остаток на «Банковские счета»: B, E, F, «расходится», «Только в ZenMoney»", { timeout: 240_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-11T05:00:00Z") });
  const zm = createFakeZenmoney();
  zm.instrument({ id: 3, shortTitle: "EUR" });
  zm.instrument({ id: 2, shortTitle: "RUB" });
  zm.account({ id: "zm-b", title: "Banco B", type: "checking", instrument: 3, balance: 838.51 });
  zm.account({ id: "zm-d", title: "Banco D", type: "checking", instrument: 3, balance: 111 });
  zm.account({ id: "zm-e", title: "Т-Банк Кредитка", type: "ccard", instrument: 2, balance: -194085.79 });
  zm.account({ id: "zm-f", title: "Накопительный", type: "checking", instrument: 2, balance: 6302.47 });
  zm.account({ id: "zm-x", title: "Счёт сестры", type: "checking", instrument: 3, balance: 50 });
  t.mock.method(globalThis, "fetch", zm.fetch(globalThis.fetch.bind(globalThis)));
  const { bb, harness, post, rpc, unlock } = await setup(t);
  fakeVault(harness);
  const token = await unlock();
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const db = bb.storage.database();
  const b = await call("accounts.create", { bank: "Banco B", holder: "Синтетический Владелец", country: "ES", purpose: "personal",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  const d = await call("accounts.create", { bank: "Banco D", holder: "Синтетический Владелец", country: "ES", purpose: "personal",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "CAIXESBBXXX" } });
  const e = await call("accounts.create", { bank: "Т-Банк Кредитка", holder: "Синтетический Держатель", country: "RU", purpose: "personal",
    kind: "credit", currencies: ["RUB"], requisites: ruBank,
    credit: { contractNumber: "0000-01", limitMinor: "30000000", topUp: { account: ruBank.account, purpose: "Пополнение по договору 0000-01" } } });
  // The owner called «Счёт сестры» someone else's (small slice 20): never made in Ledger.
  db.prepare("INSERT INTO ledger_zenmoney_outside (zm_account, answer, at, actor) VALUES ('zm-x', 'foreign', '2026-12-10T10:00:00.000Z', 'owner')").run();
  await call("zenmoney.saveApp", { consumerKey: fakeApp.key, consumerSecret: fakeApp.secret });
  const { url } = await call("zenmoney.connect");
  const back = zm.authorize(url);
  assert.equal((await harness.behavior.fetchHttp("GET", `/zenmoney/callback${back.search}`)).status, 200);
  // The first sync makes «Накопительный» (no Ledger account matches it); the owner binds the other three.
  assert.deepEqual((await call("zenmoney.sync")).accounts, ["Накопительный"]);
  for (const [zmAccount, account] of [["zm-b", b.id], ["zm-d", d.id], ["zm-e", e.id]]) await call("zenmoney.map", { zmAccount, account });
  const balance = (account, currency, on, minor) => db.prepare(`INSERT OR REPLACE INTO ledger_account_balances (account, currency, product, on_date, minor)
    VALUES (?, ?, '', ?, ?)`).run(account, currency, on, minor);
  balance(b.id, "EUR", "2026-12-02", "10314");
  balance(d.id, "EUR", "2026-12-01", "10000");
  balance(e.id, "RUB", "2026-12-03", "-19408579");
  const onB = { incomeAccount: "zm-b", outcomeAccount: "zm-b", incomeInstrument: 3, outcomeInstrument: 3 };
  zm.transaction({ ...onB, id: tx("1"), date: "2026-12-02", income: 0.14, outcome: 0, payee: "Interes" });
  zm.transaction({ ...onB, id: tx("2"), date: "2026-12-02", income: 0, outcome: 5, payee: "Kiosko" });
  zm.transaction({ ...onB, id: tx("3"), date: "2026-12-02", income: 0, outcome: 4.6, payee: "Panaderia" });
  zm.transaction({ ...onB, id: tx("4"), date: "2026-12-05", income: 744.83, outcome: 0, payee: "Devolucion" });
  zm.transaction({ incomeAccount: "zm-d", outcomeAccount: "zm-d", incomeInstrument: 3, outcomeInstrument: 3, id: tx("5"), date: "2026-12-02", income: 10, outcome: 0, payee: "Bizum" });
  await call("zenmoney.sync");
  await post("/owner/revoke", token);

  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-11T05:00:00Z" }, workspacePath);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  if (shots) await mkdir(shots, { recursive: true });
  async function fits(name) {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.waitForTimeout(150);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `горизонтальная прокрутка · ${name} ${width}`);
      if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `current-${name}-${width}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
  }

  await openSection(page, "Банковские счета");
  await sectionShown(page, "Банковские счета");
  const table = body.getByRole("table", { name: "Счета владельца" });
  await table.waitFor();
  const rowOf = bank => table.locator("tbody tr").filter({ has: page.locator("strong", { hasText: new RegExp(`^${bank}$`, "u") }) }).first();
  const texts = async bank => (await rowOf(bank).locator(".ledger-account-muted, .ledger-badge, strong").allTextContents()).map(text => text.trim());

  // B: the statement plus ZenMoney's operations from its day on, checked.
  const rowB = await texts("Banco B");
  assert.ok(rowB.includes(`838,51${nb}€`), rowB.join(" | "));
  assert.ok(rowB.includes(`по выписке на 02.12.2026: 103,14${nb}€ · после неё 4 операции на +735,37${nb}€`), rowB.join(" | "));
  assert.ok(rowB.some(text => /^сверено с ZenMoney, \d\d\.\d\d \d\d:\d\d$/u.test(text)), rowB.join(" | "));
  // E: a credit card's debt and limit; nothing after the statement.
  const rowE = await texts("Т-Банк Кредитка");
  assert.ok(rowE.includes(`Долг 194${nb}085,79${nb}₽ из 300${nb}000,00${nb}₽`), rowE.join(" | "));
  assert.ok(rowE.includes(`по выписке на 03.12.2026: −194${nb}085,79${nb}₽ · после неё операций нет`), rowE.join(" | "));
  // F: made by the sync, «по ZenMoney», its card to check.
  const rowF = await texts("Накопительный");
  assert.ok(rowF.includes(`6${nb}302,47${nb}₽`) && rowF.includes("по ZenMoney") && rowF.includes("создан из ZenMoney, проверьте карточку"), rowF.join(" | "));
  // Review of the slice: its operations come from the day the sync made it (the server's day of the stand run).
  assert.ok(rowF.some(text => /^операции учитываются с \d\d\.\d\d\.\d{4}$/u.test(text)), rowF.join(" | "));
  // «расходится»: 100,00 + 10,00 against ZenMoney's 111,00; its last operation (02.12) is older than the sync — the reason.
  const rowD = await texts("Banco D");
  assert.ok(rowD.includes(`110,00${nb}€`) && rowD.includes(`расходится с ZenMoney на 1,00${nb}€ (в ZenMoney 111,00${nb}€) — ZenMoney мог ещё не получить операции банка`), rowD.join(" | "));
  // «Только в ZenMoney»: the account called «чужой», outside Ledger's totals; binding goes to the ZenMoney section.
  const rowX = await texts("Счёт сестры");
  assert.ok(rowX.includes(`50,00${nb}€`) && rowX.includes("по ZenMoney · не входит в итоги"), rowX.join(" | "));
  await fits("list");
  const bind = rowOf("Счёт сестры").getByRole("button", { name: "Привязать в ZenMoney: Счёт сестры" });
  await bind.focus();
  await page.keyboard.press("Enter");
  await sectionShown(page, "ZenMoney");
  assert.deepEqual(errors, []);
});
