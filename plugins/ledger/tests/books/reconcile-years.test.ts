// Review 3 of K2a, 1: by devengo the books and the calculation count income in different years (the operation's day, the
// IVA period placement gives) and no rule tells a defect of the books from that shift — a year «по начислению» is not
// reconciled at all: a state of its own with the reason, never «Сходятся». By cash, unchanged. Literals of the review.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ACCRUAL_NOT_RECONCILED, booksVerdict, reconcileIrpfYears } from "../../src/core/books/reconcile.ts";

const totals = (income: string) => ({ incomeMinor: income, expensesMinor: "5000" });
const accrual = new Map([[2026, "accrual" as const], [2027, "accrual" as const]]);

test("проверка 3 K2a, 1: начисление, книга потеряла доход 100,00 за 2026 (1 000,00 вместо 1 100,00) — сверка IRPF не выполняется, не «Сходятся»", () => {
  const irpf = reconcileIrpfYears([
    { year: 2026, book: totals("100000"), calc: totals("100000") },
    { year: 2027, book: totals("-10000"), calc: totals("0") },
  ], "сбор года модели 130", accrual);
  assert.deepEqual(irpf, { differences: [], accrualYears: [2026, 2027] });
  assert.deepEqual(booksVerdict({ guardOk: true, differences: [], accrualYears: irpf.accrualYears }),
    { ok: false, accrual: { years: [2026, 2027], text: ACCRUAL_NOT_RECONCILED } });
});

test("проверка 3 K2a, 1: начисление без дефекта книги (2026 — 1 100,00 / 1 000,00, 2027 — −100,00 / 0,00) — то же состояние «не выполняется»", () => {
  const irpf = reconcileIrpfYears([
    { year: 2026, book: totals("110000"), calc: totals("100000") },
    { year: 2027, book: totals("-10000"), calc: totals("0") },
  ], "модель 100", accrual);
  assert.deepEqual(irpf, { differences: [], accrualYears: [2026, 2027] });
  assert.equal(booksVerdict({ guardOk: true, differences: [], accrualYears: irpf.accrualYears }).ok, false);
  assert.equal(ACCRUAL_NOT_RECONCILED, "Сверка при начислении пока не выполняется: книга относит доход к дате операции, а расчёт — к периоду IVA, куда документ поставило размещение (исправление в следующем году, поздний импорт). Отличить дефект книги от такого сдвига по суммам года нельзя, поэтому IRPF этого года не сравнивается; 303 и 349 сверяются как обычно.");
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
