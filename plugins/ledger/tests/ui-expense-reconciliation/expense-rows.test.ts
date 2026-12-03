import assert from "node:assert/strict";
import { test } from "node:test";
import { expenseRows, expenseTotals, savedMonth } from "../../src/ui/expense-reconciliation/expense-rows.ts";

const nb = " ";
const expenses = [
  { projectId: "p", id: "e1", supplier: "Поставщик А", category: "equipment", date: "2026-11-03", minor: "12100", currency: "EUR",
    basis: "Ноутбук", vat: { baseMinor: "10000", rate: "21", vatMinor: "2100" } },
  { projectId: "p", id: "e2", supplier: "Поставщик Б", category: "other", date: "2026-11-20", minor: "990000", currency: "RUB", basis: "Такси" },
  { projectId: "p", id: "e3", supplier: "Поставщик В", category: "accountant", date: "2026-11-21", minor: "5000", currency: "EUR", basis: "Бухгалтер" },
  { projectId: "p", id: "old", supplier: "Октябрь", category: "other", date: "2026-10-30", minor: "100", currency: "EUR", basis: "Прошлый месяц" },
] as const;
const originals = [{ id: "a".repeat(64), projectId: "p", expenseId: "e1", kind: "receipt", name: "check.pdf", format: "application/pdf",
  size: 3, sha256: "a".repeat(64), provenance: { kind: "manual", verification: "manual" } }] as const;
const compensations = [
  { projectId: "p", expenseId: "e2", receiptId: "r2", receiptName: "taxi.jpg", minor: "990000", currency: "RUB", status: "pending" },
  { projectId: "p", expenseId: "e3", receiptId: "r3", receiptName: "acc.pdf", minor: "5000", currency: "EUR", status: "confirmed" },
] as const;

test("расходы месяца: дата, поставщик, категория, сумма, IVA, оригинал и компенсация; новые сверху", () => {
  const rows = expenseRows({ month: "2026-11", expenses, originals, compensations });
  assert.deepEqual(rows.map(row => [row.date, row.supplier, row.category, row.amount, row.vat, row.original?.name ?? null, row.compensation]), [
    ["21.11.2026", "Поставщик В", "Бухгалтер", `50,00${nb}€`, "—", null, "Подтверждена"],
    ["20.11.2026", "Поставщик Б", "Прочее", `9${nb}900,00${nb}₽`, "—", null, "Ждёт подтверждения"],
    ["03.11.2026", "Поставщик А", "Оборудование", `121,00${nb}€`, `100,00${nb}€ · 21 % · 21,00${nb}€`, "check.pdf", "—"],
  ]);
  assert.deepEqual(rows[1].claim?.receiptId, "r2");
  assert.equal(rows[0].claim, undefined, "Подтверждённую компенсацию повторно не подтверждают");
});

test("итоги месяца по валютам отдельно: евро и рубли не складываются", () => {
  assert.deepEqual(expenseTotals(expenseRows({ month: "2026-11", expenses, originals, compensations })), [`9${nb}900,00${nb}₽`, `171,00${nb}€`]);
  assert.deepEqual(expenseTotals(expenseRows({ month: "2026-12", expenses, originals, compensations })), []);
});

// An expense dated in another month moves the table to that month and says where it went.
test("расход другого месяца: таблица переходит на его месяц с плашкой", () => {
  assert.deepEqual(savedMonth("2026-10-30", "2026-11"), { month: "2026-10", notice: "Расход сохранён в октябре 2026." });
  assert.deepEqual(savedMonth("2027-05-02", "2026-11"), { month: "2027-05", notice: "Расход сохранён в мае 2027." });
  assert.equal(savedMonth("2026-11-02", "2026-11"), undefined);
});
