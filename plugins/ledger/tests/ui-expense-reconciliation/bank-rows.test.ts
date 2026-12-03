import assert from "node:assert/strict";
import { test } from "node:test";
import { bankPeriods, bankRows } from "../../src/ui/expense-reconciliation/bank-rows.ts";

const nb = " ";
const operations = [
  { account: "BBVA", id: "in-1", date: "2026-11-28", minor: "717500", currency: "EUR", description: "Оплата счёта 7" },
  { account: "BBVA", id: "in-2", date: "2026-11-02", minor: "1000", currency: "EUR", description: "" },
  { account: "BBVA", id: "fee", date: "2026-11-05", minor: "-350", currency: "EUR", description: "Комиссия банка" },
  { account: "BBVA", id: "oct", date: "2026-10-30", minor: "5000", currency: "EUR", description: "Октябрь" },
  { account: "OTHER", id: "x", date: "2026-11-01", minor: "100", currency: "EUR", description: "Другой счёт" },
] as const;
const invoices = [
  { archive: "itq", year: 2026, number: "7", currency: "EUR", minor: "717500", label: "№ 7 · 2026 · itq" },
  { archive: "itq", year: 2026, number: "8", currency: "RUB", minor: "1000", label: "№ 8 · 2026 · itq" },
] as const;

test("операции счёта новые сверху: предложенный счёт по сумме и валюте, списания отметкой", () => {
  assert.deepEqual(bankRows({ account: "BBVA", period: "2026-11", operations, invoices }).map(row =>
    [row.id, row.date, row.description, row.amount, row.suggested?.label ?? "—", row.incoming]), [
    ["in-1", "28.11.2026", "Оплата счёта 7", `7${nb}175,00${nb}€`, "№ 7 · 2026 · itq", true],
    ["fee", "05.11.2026", "Комиссия банка", `−3,50${nb}€`, "—", false],
    ["in-2", "02.11.2026", "Без описания", `10,00${nb}€`, "—", true],
  ]);
  assert.deepEqual(bankRows({ account: "BBVA", period: "", operations, invoices }).map(row => row.id), ["in-1", "fee", "in-2", "oct"]);
});

test("периоды — месяцы операций счёта, новые первыми", () => {
  assert.deepEqual(bankPeriods("BBVA", operations), ["2026-11", "2026-10"]);
});
