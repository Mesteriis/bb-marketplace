import assert from "node:assert/strict";
import { test } from "node:test";
import { pairRef, suggestTransfers } from "../../src/core/accounts/transfers.ts";
import { balanceSummary } from "../../src/core/accounts/balances.ts";

const op = (account: string, id: string, date: string, minor: string, currency = "EUR") =>
  ({ account, id, date, minor, currency, description: "" });

test("перевод: списание и поступление той же суммы и валюты в пределах 3 дней", () => {
  const operations = [
    op("bbva-autonomo", "a1", "2026-09-01", "-50000"),
    op("bbva-personal", "p1", "2026-09-03", "50000"),
    op("bbva-personal", "p2", "2026-09-10", "50000"),
    op("bbva-autonomo", "a2", "2026-09-20", "-7000"),
    op("bbva-personal", "p3", "2026-09-24", "7000"),
    op("tbank", "t1", "2026-09-05", "-1000000", "RUB"),
    op("tbank-credit", "c1", "2026-09-05", "1000000", "RUB"),
    op("revolut", "r1", "2026-09-07", "-2000", "EUR"),
    op("revolut", "r2", "2026-09-07", "2150", "USD"),
    op("bbva-personal", "same-account", "2026-09-07", "2000"),
    op("bbva-personal", "same-account-out", "2026-09-07", "-2000"),
  ];
  assert.deepEqual(suggestTransfers(operations, new Set()), [
    { from: { account: "bbva-autonomo", id: "a1" }, to: { account: "bbva-personal", id: "p1" }, minor: "50000", currency: "EUR",
      fromDate: "2026-09-01", toDate: "2026-09-03" },
    { from: { account: "tbank", id: "t1" }, to: { account: "tbank-credit", id: "c1" }, minor: "1000000", currency: "RUB",
      fromDate: "2026-09-05", toDate: "2026-09-05" },
    { from: { account: "revolut", id: "r1" }, to: { account: "bbva-personal", id: "same-account" }, minor: "2000", currency: "EUR",
      fromDate: "2026-09-07", toDate: "2026-09-07" },
  ]);
  const decided = new Set(["bbva-autonomo\u0000a1", "tbank\u0000t1"]);
  assert.deepEqual(suggestTransfers(operations, decided).map(row => row.from.id), ["r1"]);
});

test("остатки: по странам отдельно, без общего итога; кредитка — долг и лимит", () => {
  const accounts = [
    { id: "bbva-personal", bank: "BBVA", country: "ES", kind: "current" as const, mask: "•• 1332", closedOn: undefined, limitMinor: null },
    { id: "revolut", bank: "Revolut", country: "LT", kind: "current" as const, mask: "•• 8901", closedOn: undefined, limitMinor: null },
    { id: "tbank-credit", bank: "Т-Банк", country: "RU", kind: "credit" as const, mask: "•• 4321", closedOn: undefined, limitMinor: "30000000" },
    { id: "bbva-old", bank: "BBVA", country: "ES", kind: "current" as const, mask: null, closedOn: "2024-05-01", limitMinor: null },
  ];
  const balances = [
    { account: "bbva-personal", currency: "EUR", product: "", on: "2026-11-30", minor: "123456" },
    { account: "revolut", currency: "USD", product: "Текущий", on: "2026-11-07", minor: "1050" },
    { account: "revolut", currency: "EUR", product: "Текущий", on: "2026-11-07", minor: "6730" },
    { account: "tbank-credit", currency: "RUB", product: "", on: "2026-11-20", minor: "-4500000" },
  ];
  assert.deepEqual(balanceSummary(accounts, balances), [
    { country: "ES", accounts: [
      { id: "bbva-personal", rows: [{ currency: "EUR", product: "", on: "2026-11-30", minor: "123456", debtMinor: null }] },
      { id: "bbva-old", rows: [] },
    ] },
    { country: "LT", accounts: [
      { id: "revolut", rows: [
        { currency: "EUR", product: "Текущий", on: "2026-11-07", minor: "6730", debtMinor: null },
        { currency: "USD", product: "Текущий", on: "2026-11-07", minor: "1050", debtMinor: null },
      ] },
    ] },
    { country: "RU", accounts: [
      { id: "tbank-credit", rows: [{ currency: "RUB", product: "", on: "2026-11-20", minor: "-4500000", debtMinor: "4500000" }] },
    ] },
  ]);
});

test("отклонённая пара исключает только себя: списание предлагается с другим поступлением", () => {
  const operations = [
    op("bbva-autonomo", "rent", "2026-10-01", "-50000"),
    op("bbva-personal", "in1", "2026-10-01", "50000"),
    op("bbva-personal", "in2", "2026-10-01", "50000"),
  ];
  assert.deepEqual(suggestTransfers(operations, new Set()).map(row => [row.from.id, row.to.id]), [["rent", "in1"]]);
  const rejected = new Set([pairRef({ account: "bbva-autonomo", id: "rent" }, { account: "bbva-personal", id: "in1" })]);
  assert.deepEqual(suggestTransfers(operations, new Set(), rejected).map(row => [row.from.id, row.to.id]), [["rent", "in2"]]);
});
