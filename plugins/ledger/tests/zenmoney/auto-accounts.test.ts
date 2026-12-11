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
const none = { mapped: new Map(), foreign: new Set<string>(), created: new Set<string>(), wallets: new Map<string, string>(), suggested: new Set<string>() };

test("непривязанный checking RUB — создать: RU, текущий, валюта RUB; EUR — ES; наличные — кошелёк", () => {
  assert.deepEqual(planZenmoneyAccounts([zm("z-kop", "Инвесткопилка", "checking", 2), zm("z-n26", "N26", "checking", 3), zm("z-cash", "Наличные", "cash", 3)], instruments, none), [
    { kind: "create", zmAccount: "z-cash", currency: "EUR", account: { bank: "Наличные", country: "ES", purpose: "personal", kind: "cash", currencies: ["EUR"] } },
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

test("вторая валюта уже привязанного банка (то же название без кода валюты или тот же номер) — валюта к тому же счёту", () => {
  const accounts = [zm("zm-rev-eur", "Revolut EUR", "checking", 3), zm("zm-rev-usd", "Revolut USD", "checking", 1),
    zm("zm-bbva", "BBVA", "ccard", 3, { syncID: ["1332"] }), zm("zm-bbva-usd", "Visa USD", "ccard", 1, { syncID: ["1332"] })];
  const mapped = new Map([["zm-rev-eur", { account: "acct-rev", currency: "EUR" }], ["zm-bbva", { account: "acct-bbva", currency: "EUR" }]]);
  assert.deepEqual(planZenmoneyAccounts(accounts, instruments, { ...none, mapped }), [
    { kind: "currency", zmAccount: "zm-bbva-usd", currency: "USD", account: "acct-bbva" },
    { kind: "currency", zmAccount: "zm-rev-usd", currency: "USD", account: "acct-rev" },
  ]);
});

test("у счёта ZenMoney есть подходящий счёт Ledger (подсказка привязки) — он не «только в ZenMoney», не создаётся", () => {
  assert.deepEqual(planZenmoneyAccounts([zm("zm-bbva", "BBVA Visa", "ccard", 3, { syncID: ["1332"] })], instruments, { ...none, suggested: new Set(["zm-bbva"]) }), []);
});

test("кошелёк этой страны и валюты уже есть — привязать к нему, не создавать второй", () => {
  assert.deepEqual(planZenmoneyAccounts([zm("z-cash", "Кошелёк", "cash", 3)], instruments, { ...none, wallets: new Map([["ES\u0000EUR", "acct-wallet"]]) }),
    [{ kind: "bind", zmAccount: "z-cash", currency: "EUR", account: "acct-wallet" }]);
});

test("код валюты инструмента не из трёх латинских букв (\"руб\", \"\") — счёт не создаётся, синхронизация не падает", () => {
  const odd = new Map([[7, "руб"], [8, ""], [9, "BTC2"]]);
  assert.deepEqual(planZenmoneyAccounts([zm("z1", "Один", "checking", 7), zm("z2", "Два", "checking", 8), zm("z3", "Три", "checking", 9)], odd, none), []);
});
