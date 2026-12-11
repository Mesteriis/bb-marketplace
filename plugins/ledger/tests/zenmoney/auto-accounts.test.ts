// Fix 1 of the current-balance task (the owner's word of 11.12.2026): ZenMoney accounts bound nowhere are created in Ledger
// at the sync — the plan. Not for a debt, an archived or removed account, an account the owner called «чужой» (slice 20),
// one created before (closed or unbound since: never again) or one without a currency. A second currency of a bank already
// bound (Revolut EUR and USD) is added to that account. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { planZenmoneyAccounts } from "../../src/core/zenmoney/accounts.ts";

const zm = (id: string, title: string, type: string, instrument: number | null, extra: object = {}) =>
  ({ id, title, type, instrument, balance: 0, archive: false, syncID: null, removed: false, ...extra });
const instruments = new Map([[1, "USD"], [2, "RUB"], [3, "EUR"]]);
const none = { mapped: new Map(), foreign: new Set<string>(), created: new Set<string>(), suggested: new Set<string>() };

test("непривязанный checking RUB — создать: RU, текущий, валюта RUB; EUR — ES; наличные — нет", () => {
  assert.deepEqual(planZenmoneyAccounts([zm("z-kop", "Инвесткопилка", "checking", 2), zm("z-n26", "N26", "checking", 3), zm("z-cash", "Наличные", "cash", 3)], instruments, none), [
    { kind: "create", zmAccount: "z-kop", currency: "RUB", account: { bank: "Инвесткопилка", country: "RU", purpose: "personal", kind: "current", currencies: ["RUB"] } },
    { kind: "create", zmAccount: "z-n26", currency: "EUR", account: { bank: "N26", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"] } },
  ]);
});

test("не создаются: debt, archive, removed, без валюты, «чужой», созданный раньше, уже привязанный", () => {
  const accounts = [zm("z-debt", "Долги", "debt", 2), zm("z-old", "Старый", "checking", 2, { archive: true }), zm("z-del", "Удалён", "checking", 2, { removed: true }),
    zm("z-none", "Без валюты", "checking", null), zm("z-foreign", "Чужой", "checking", 3), zm("z-done", "Был", "checking", 3), zm("z-bound", "Привязан", "checking", 3)];
  assert.deepEqual(planZenmoneyAccounts(accounts, instruments, { ...none, mapped: new Map([["z-bound", { account: "acct-1", currency: "EUR" }]]),
    foreign: new Set(["z-foreign"]), created: new Set(["z-done"]) }), []);
});

test("вторая валюта: то же название, что у привязанного счёта ZenMoney (без кода валюты), — к тому же счёту; один номер при другом названии — нет", () => {
  const accounts = [zm("zm-rev-eur", "Revolut EUR", "checking", 3), zm("zm-rev-usd", "Revolut USD", "checking", 1),
    zm("zm-bbva", "BBVA", "ccard", 3, { syncID: ["1332"] }), zm("zm-bbva-usd", "Visa USD", "ccard", 1, { syncID: ["1332"] })];
  const mapped = new Map([["zm-rev-eur", { account: "acct-rev", currency: "EUR" }], ["zm-bbva", { account: "acct-bbva", currency: "EUR" }]]);
  assert.deepEqual(planZenmoneyAccounts(accounts, instruments, { ...none, mapped }), [
    // Review of the slice: «Visa USD» shares a number with «BBVA» but not its title — another account.
    { kind: "create", zmAccount: "zm-bbva-usd", currency: "USD", account: { bank: "Visa USD", country: "ES", purpose: "personal", kind: "current", currencies: ["USD"] } },
    { kind: "currency", zmAccount: "zm-rev-usd", currency: "USD", account: "acct-rev" },
  ]);
});

test("у счёта ZenMoney есть подходящий счёт Ledger (подсказка привязки) — он не «только в ZenMoney», не создаётся", () => {
  assert.deepEqual(planZenmoneyAccounts([zm("zm-bbva", "BBVA Visa", "ccard", 3, { syncID: ["1332"] })], instruments, { ...none, suggested: new Set(["zm-bbva"]) }), []);
});


test("код валюты инструмента не из трёх латинских букв (\"руб\", \"\") — счёт не создаётся, синхронизация не падает", () => {
  const odd = new Map([[7, "руб"], [8, ""], [9, "BTC2"]]);
  assert.deepEqual(planZenmoneyAccounts([zm("z1", "Один", "checking", 7), zm("z2", "Два", "checking", 8), zm("z3", "Три", "checking", 9)], odd, none), []);
});

// Review of the current-balance slice, items 1–2 (the coordinator's decision): a second currency only by the title of the
// ZenMoney account already bound to that Ledger account (Revolut's pair), never for cash; a cash account is never made or
// bound — its history would double the wallet Ledger keeps by counts and withdrawals.
test("ревью: «Наличные» RUB не добавляются к кошельку ES EUR, а «Наличные» EUR — не к нему тоже: наличные не создаются и не привязываются", () => {
  const accounts = [zm("zm-cash-eur", "Наличные", "cash", 3), zm("zm-cash-rub", "Наличные", "cash", 2)];
  const mapped = new Map([["zm-cash-eur", { account: "acct-wallet", currency: "EUR" }]]);
  assert.deepEqual(planZenmoneyAccounts(accounts, instruments, { ...none, mapped }), []);
  assert.deepEqual(planZenmoneyAccounts([zm("z-cash", "Кошелёк", "cash", 3)], instruments, none), []);
});

test("ревью: «Карта» EUR с номером 2222 не добавляется к «Карта» RUB с номером 1111 другого банка — создаётся отдельным счётом", () => {
  const accounts = [zm("zm-t", "Карта", "ccard", 2, { syncID: ["1111"] }), zm("zm-x", "Карта", "ccard", 3, { syncID: ["2222"] })];
  const mapped = new Map([["zm-t", { account: "acct-tinkoff", currency: "RUB" }]]);
  assert.deepEqual(planZenmoneyAccounts(accounts, instruments, { ...none, mapped }), [
    { kind: "create", zmAccount: "zm-x", currency: "EUR", account: { bank: "Карта", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"] } }]);
});

test("ревью: совпадения названия счёта ZenMoney с банком счёта Ledger мало — валюта добавляется только по названию привязанного счёта ZenMoney", () => {
  // «Revolut USD» against the bound «Revolut EUR»: Revolut's pair. «Revolut Business» against it — another account.
  const accounts = [zm("zm-rev-eur", "Revolut EUR", "checking", 3), zm("zm-rev-usd", "Revolut USD", "checking", 1), zm("zm-rev-biz", "Revolut Business", "checking", 1)];
  const mapped = new Map([["zm-rev-eur", { account: "acct-rev", currency: "EUR" }]]);
  assert.deepEqual(planZenmoneyAccounts(accounts, instruments, { ...none, mapped }).map(plan => [plan.kind, plan.zmAccount]),
    [["create", "zm-rev-biz"], ["currency", "zm-rev-usd"]]);
});
