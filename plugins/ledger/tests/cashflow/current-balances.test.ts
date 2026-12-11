// The owner's word of 11.12.2026 («Конверты» showed the statements' old balances — «данные не корректные»): the money
// screens and calculations take an account's current balance (the statement plus what came after, or ZenMoney's). Numbers
// from «Конверты» of the owner's copy, as synthetic data. Nothing is converted; wallets keep their counts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { currentBalances, currentStatementRows } from "../../src/core/accounts/current.ts";
import { regionLines } from "../../src/core/cashflow/balances.ts";
import { accountsEnvelope, freeEnvelope } from "../../src/core/cashflow/envelopes.ts";

const syncedAt = "2026-12-11T09:30:00.000Z";
const statements = [
  { account: "b", currency: "EUR", product: "", on: "2026-12-02", minor: "10314" },
  { account: "a", currency: "EUR", product: "", on: "2026-11-30", minor: "152679" },
  { account: "c", currency: "EUR", product: "Текущий", on: "2026-11-08", minor: "1900" },
  { account: "n", currency: "EUR", product: "", on: "2026-12-05", minor: "79084" },
  { account: "w", currency: "EUR", product: "cash", on: "2026-12-04", minor: "3000000" },
];
const op = (account: string, currency: string, date: string, minor: string) => ({ account, currency, date, minor, covered: false });
const current = currentBalances({ statements, syncedAt,
  operations: [op("b", "EUR", "2026-12-02", "552182"), op("a", "EUR", "2026-12-09", "390924"), op("c", "EUR", "2026-11-10", "-600")],
  zenmoney: [{ account: "b", currency: "EUR", minor: "529008" }, { account: "a", currency: "EUR", minor: "543603" },
    { account: "c", currency: "EUR", minor: "1300" }, { account: "c", currency: "USD", minor: "0" }] });
const account = (id: string, currencies: string[], kind: "current" | "cash" = "current") =>
  ({ id, title: id.toUpperCase(), country: "ES", kind, purpose: "personal" as const, currencies, archived: false });
const accounts = [account("a", ["EUR"]), account("b", ["EUR"]), account("c", ["EUR", "USD"]), account("n", ["EUR"]), account("w", ["EUR"], "cash")];

test("«На счетах» Испании: 5 624,96 + 5 436,03 + 13,00 + 790,84 + 30 000,00 = 41 864,83 €; USD отдельно 0,00 $", () => {
  const money = regionLines(accounts, currentStatementRows(statements, current), "2026-12-11");
  assert.deepEqual(money.ES.totals, [{ currency: "EUR", minor: "4186483", partial: false }, { currency: "USD", minor: "0", partial: false }]);
  assert.deepEqual(money.ES.lines.map(line => [line.account, line.currency, line.minor, line.on, line.stale]), [
    ["a", "EUR", "543603", "2026-12-11", false], ["b", "EUR", "562496", "2026-12-11", false], ["c", "EUR", "1300", "2026-12-11", false],
    ["c", "USD", "0", "2026-12-11", false], ["n", "EUR", "79084", "2026-12-05", false], ["w", "EUR", "3000000", "2026-12-04", false],
  ]);
  // «Свободно»: before 32 439,77 − 7 158,31 promised = 25 281,46 €; now 41 864,83 − 7 158,31 = 34 706,52 €.
  const envelope = accountsEnvelope("ES", money.ES);
  const promised = { ...envelope, id: "taxes" as const, minor: "715831" };
  assert.deepEqual([envelope.minor, freeEnvelope("ES", envelope, [promised]).minor], ["4186483", "3470652"]);
});

test("происхождение строки: выписка + операции, «по ZenMoney», расхождение; кошелёк и счёт без ZenMoney — как прежде", () => {
  const money = regionLines(accounts, currentStatementRows(statements, current), "2026-12-11");
  assert.deepEqual(money.ES.lines.map(line => [line.account, line.currency, line.origin]), [
    ["a", "EUR", { kind: "statement", statementOn: "2026-11-30", count: 1, diffMinor: "0", bound: true }],
    ["b", "EUR", { kind: "statement", statementOn: "2026-12-02", count: 1, diffMinor: "33488", bound: true }],
    ["c", "EUR", { kind: "statement", statementOn: "2026-11-08", count: 1, diffMinor: "0", bound: true }],
    ["c", "USD", { kind: "zenmoney", statementOn: null, count: 0, diffMinor: "0", bound: true }],
    ["n", "EUR", { kind: "statement", statementOn: "2026-12-05", count: 0, diffMinor: null, bound: false }],
    ["w", "EUR", null],
  ]);
});

test("«устарел» у счёта без ZenMoney — по выписке старше 7 дней; привязанный со старой выпиской и свежей синхронизацией — нет", () => {
  const old = [{ account: "n", currency: "EUR", product: "", on: "2026-11-30", minor: "79084" }, { account: "a", currency: "EUR", product: "", on: "2026-11-30", minor: "152679" }];
  const now = currentBalances({ statements: old, syncedAt, operations: [], zenmoney: [{ account: "a", currency: "EUR", minor: "152679" }] });
  const money = regionLines([account("a", ["EUR"]), account("n", ["EUR"])], currentStatementRows(old, now), "2026-12-11");
  assert.deepEqual(money.ES.lines.map(line => [line.account, line.on, line.stale]), [["a", "2026-12-11", false], ["n", "2026-11-30", true]]);
});

// Review of 6fd32df9: a cash wallet's balance is its last count (as on «Банковские счета»); a ZenMoney account bound to
// it adds no second row and no «расходится». The rule lives in the core's assembly.
test("кошелёк с пересчётом 30 000,00 ₽ и привязанным ZenMoney 29 000,00 ₽ — одна строка 30 000,00 ₽; «На счетах» RUB 42 154,01 ₽", () => {
  const rows = [{ account: "w", currency: "RUB", product: "cash", on: "2026-12-04", minor: "3000000" },
    { account: "r", currency: "RUB", product: "", on: "2026-12-10", minor: "1215401" }];
  const now = currentBalances({ statements: rows, syncedAt, wallets: ["w"],
    operations: [op("w", "RUB", "2026-12-06", "-100000")], zenmoney: [{ account: "w", currency: "RUB", minor: "2900000" }] });
  const russia = (id: string, kind: "current" | "cash" = "current") => ({ ...account(id, ["RUB"], kind), country: "RU" as const });
  const money = regionLines([russia("r"), russia("w", "cash")], currentStatementRows(rows, now), "2026-12-11");
  assert.deepEqual(money.RU.lines.map(line => [line.account, line.minor, line.origin]), [
    ["r", "1215401", { kind: "statement", statementOn: "2026-12-10", count: 0, diffMinor: null, bound: false }], ["w", "3000000", null]]);
  assert.deepEqual(money.RU.totals, [{ currency: "RUB", minor: "4215401", partial: false }]);
  assert.equal(now.has("w\u0000RUB"), false);
});

test("кошелёк без пересчёта с привязкой ZenMoney — строки нет: ZenMoney молча не подставляется", () => {
  const now = currentBalances({ statements: [], syncedAt, wallets: ["w"], operations: [], zenmoney: [{ account: "w", currency: "RUB", minor: "2900000" }] });
  assert.deepEqual(currentStatementRows([], now), []);
});

// Review of 6fd32df9: an account bound to ZenMoney is stale when the last sync is older than 7 days (the statement's threshold).
test("«устарел» у привязанного счёта по дню синхронизации: 03.12.2026 при сегодня 11.12.2026 — да, 05.12.2026 — нет", () => {
  const rows = [{ account: "a", currency: "EUR", product: "", on: "2026-11-30", minor: "152679" }];
  const at = (synced: string) => regionLines([account("a", ["EUR"])], currentStatementRows(rows, currentBalances({ statements: rows, syncedAt: synced,
    operations: [], zenmoney: [{ account: "a", currency: "EUR", minor: "152679" }] })), "2026-12-11").ES.lines.map(line => [line.on, line.stale]);
  assert.deepEqual(at("2026-12-03T18:00:00.000Z"), [["2026-12-03", true]]);
  assert.deepEqual(at("2026-12-05T08:00:00.000Z"), [["2026-12-05", false]]);
});
