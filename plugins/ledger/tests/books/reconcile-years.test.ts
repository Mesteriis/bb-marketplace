// Review 3 of K2a, 1 → K2b, stage 3: by devengo a year is reconciled again — the books count a sale's income in the year the
// calculation does (a correction where its 303 row stands), so a difference of the year is the books' own. Literals of the
// review's example. By cash, unchanged.
import assert from "node:assert/strict";
import { test } from "node:test";
import { booksVerdict, reconcileIrpfYears } from "../../src/core/books/reconcile.ts";

const totals = (income: string) => ({ incomeMinor: income, expensesMinor: "5000" });
const accrual = new Map([[2026, "accrual" as const], [2027, "accrual" as const]]);

// K2b, stage 3: the books date a correction's income by devengo where its 303 row stands — the calculation's rule — so the
// reviewer's example (B 20.11.2026 100,00; A 05.12.2026 1 000,00; its correction 10.02.2027 −100,00 placed in IV 2026) is
// 2026 — 1 000,00, 2027 — 0,00 in both; each year is compared as by cash.
test("K2b, этап 3 (проверка 3 K2a, 1): начисление, книга потеряла доход B 100,00 за 2026 — 900,00 против 1 000,00, красное, не «Сходятся»", () => {
  const irpf = reconcileIrpfYears([
    { year: 2026, book: totals("90000"), calc: totals("100000") },
    { year: 2027, book: totals("0"), calc: totals("0") },
  ], "сбор года модели 130", accrual);
  assert.deepEqual([irpf.accrualYears, irpf.differences.map(row => [row.period, row.title, row.book, row.calc, row.explained])],
    [[], [["2026", "доход (сбор года модели 130)", "900,00 €", "1 000,00 €", null]]]);
  assert.deepEqual(booksVerdict({ guardOk: true, differences: irpf.differences, accrualYears: irpf.accrualYears }), { ok: false, accrual: null });
});

test("K2b, этап 3 (проверка 3 K2a, 1): начисление без дефекта книги — 2026: 1 000,00 / 1 000,00, 2027: 0,00 / 0,00 — «Сходятся»", () => {
  const irpf = reconcileIrpfYears([
    { year: 2026, book: totals("100000"), calc: totals("100000") },
    { year: 2027, book: totals("0"), calc: totals("0") },
  ], "модель 100", accrual);
  assert.deepEqual(irpf, { differences: [], accrualYears: [] });
  assert.deepEqual(booksVerdict({ guardOk: true, differences: [], accrualYears: irpf.accrualYears }), { ok: true, accrual: null });
});

test("проверка 3 K2a, 1: по кассе — сравнение как прежде: 1 000,00 / 1 100,00 — красное; равные — «Сходятся»", () => {
  const cash = new Map([[2026, "cash" as const]]);
  const red = reconcileIrpfYears([{ year: 2026, book: totals("100000"), calc: totals("110000") }], "сбор года модели 130", cash);
  assert.deepEqual([red.accrualYears, red.differences.map(row => [row.period, row.title, row.book, row.calc, row.explained])],
    [[], [["2026", "доход (сбор года модели 130)", "1 000,00 €", "1 100,00 €", null]]]);
  assert.deepEqual(booksVerdict({ guardOk: true, differences: red.differences, accrualYears: [] }), { ok: false, accrual: null });
  const green = reconcileIrpfYears([{ year: 2026, book: totals("100000"), calc: totals("100000") }], "сбор года модели 130", new Map());
  assert.deepEqual(booksVerdict({ guardOk: true, differences: green.differences, accrualYears: green.accrualYears }), { ok: true, accrual: null });
});

test("K2b, этап 3: начисление, книга потеряла доход B — строка документа «Счёт № DEAL/2026/1 · Cliente» (год отнесения 2026): 0,00 против 100,00; A сходится", async () => {
  const { incomeByDocument } = await import("../../src/core/books/reconcile.ts");
  const line = (document: string, number: string, minor: string, date: string) => ({ book: "issued" as const, document, number, title: "Cliente", counterparty: null,
    operationOn: date, period: { year: 2026, quarter: 4 }, currency: "EUR", vat: null, irpf: { minor, date } });
  const book = [line("sale:manual:A:0", "DEAL/2026/2", "100000", "2026-12-05"), line("sale:manual:A:0:rect:R:0", "DEAL/2027/R/1", "-10000", "2026-12-05")];
  const calc = [{ id: "manual:B:0", minor: "10000", description: "Счёт № DEAL/2026/1 · Cliente" }, { id: "manual:A:0", minor: "100000", description: "Счёт № DEAL/2026/2 · Cliente" },
    { id: "manual:A:0:rect:R:0", minor: "-10000", description: "Счёт № DEAL/2027/R/1 · Cliente" }];
  assert.deepEqual(incomeByDocument(book, calc, 2026, "2027-02-10").map(row => [row.document, row.title, row.book, row.calc, row.explained]),
    [["sale:manual:B:0", "доход документа «Счёт № DEAL/2026/1 · Cliente» (год отнесения 2026)", "0,00 €", "100,00 €", null]]);
  assert.deepEqual(incomeByDocument(book, [], 2027, "2027-02-10"), []);
});
