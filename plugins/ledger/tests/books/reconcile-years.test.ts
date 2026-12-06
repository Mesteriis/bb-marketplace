// Review 2 of K2a, 3–4: a document the books and the calculation count in different years (devengo) is an ambiguity of the
// norm where the books with it moved equal the calculation exactly — apart, not red. A calculation counting it in both years
// (its book's year agrees without the move) is named as the calculation's defect. Literals of the review's histories.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { YearShift } from "../../src/core/books/build.ts";
import { reconcileIrpfYears } from "../../src/core/books/reconcile.ts";

const late: YearShift = { document: "sale:arch:2026:1", number: "1", title: "Cliente", bookYear: 2026, calcYear: 2027, minor: "98024", kind: "late" };
const totals = (income: string) => ({ incomeMinor: income, expensesMinor: "5000" });

test("проверка 2 K2a: сдвиг года подтверждён обоими годами — неоднозначно, не красное", () => {
  const result = reconcileIrpfYears([
    { year: 2026, book: totals("1098024"), calc: totals("1000000") },
    { year: 2027, book: totals("0"), calc: totals("98024") },
  ], "сбор года модели 130", [late]);
  assert.deepEqual(result.differences.filter(row => row.explained === null), []);
  assert.deepEqual(result.ambiguous.map(row => [row.document, row.bookYear, row.calcYear, row.minor]), [["sale:arch:2026:1", 2026, 2027, "98024"]]);
});

test("проверка 2 K2a: расчёт считает документ в обоих годах — неоднозначно, с названным дефектом расчёта; не красное", () => {
  const result = reconcileIrpfYears([
    { year: 2026, book: totals("1098024"), calc: totals("1098024") },
    { year: 2027, book: totals("0"), calc: totals("98024") },
  ], "сбор года модели 130", [late]);
  assert.deepEqual(result.differences.filter(row => row.explained === null), []);
  assert.deepEqual(result.ambiguous.map(row => [row.document, row.bookYear, row.calcYear, row.minor, row.text]), [["sale:arch:2026:1", 2026, 2027, "98024",
    "Счёт подан поздно: книга — в году операции (2026), расчёт считает его дважды — в 2026 и ещё раз в 2027 (дефект расчёта по начислению, исправляется отдельно). По ст. 14.1.a LIRPF доход — по дате операции; вопрос бухгалтеру."]]);
});

test("проверка 2 K2a: разница дохода не равна ни одному набору сдвигов — красное, неоднозначного нет", () => {
  const result = reconcileIrpfYears([
    { year: 2026, book: totals("1098024"), calc: totals("1000001") },
    { year: 2027, book: totals("0"), calc: totals("98024") },
  ], "сбор года модели 130", [late]);
  assert.deepEqual(result.ambiguous.map(row => row.calcYear), [2027]);
  assert.deepEqual(result.differences.filter(row => row.explained === null).map(row => [row.period, row.title, row.book, row.calc]),
    [["2026", "доход (сбор года модели 130)", "10 980,24 €", "10 000,01 €"]]);
});

test("проверка 2 K2a: два сдвига, в каждом году нужен свой (поздний счёт в 2027, исправление 2027 — в 2026) — оба неоднозначны", () => {
  const correction: YearShift = { document: "sale:manual:1:0:rect:2:0", number: "DEAL/2027/R/1", title: "Cliente", bookYear: 2027, calcYear: 2026, minor: "-670", kind: "correction" };
  const result = reconcileIrpfYears([
    { year: 2026, book: totals("1106792"), calc: totals("1106122") },
    { year: 2027, book: totals("-670"), calc: totals("202247") },
  ], "сбор года модели 130", [{ ...late, minor: "202917" }, correction]);
  assert.deepEqual(result.differences.filter(row => row.explained === null), []);
  assert.deepEqual(result.ambiguous.map(row => [row.document, row.calcYear, row.minor]).sort(), [["sale:arch:2026:1", 2027, "202917"], ["sale:manual:1:0:rect:2:0", 2026, "-670"]]);
});

test("проверка 2 K2a: второй год сдвига не сравнивается (модель 100 его ещё не считает) — сдвиг не опровергнут, неоднозначно", () => {
  const result = reconcileIrpfYears([{ year: 2026, book: totals("1098024"), calc: totals("1000000") }], "модель 100", [late]);
  assert.deepEqual(result.differences.filter(row => row.explained === null), []);
  assert.deepEqual(result.ambiguous.map(row => row.document), ["sale:arch:2026:1"]);
});

test("проверка 2 K2a: сдвиг подтверждён по доходу, а расходы расходятся отдельно — неоднозначный доход и красные расходы", () => {
  const result = reconcileIrpfYears([
    { year: 2026, book: { incomeMinor: "1098024", expensesMinor: "66789" }, calc: { incomeMinor: "1000000", expensesMinor: "65147" } },
    { year: 2027, book: totals("0"), calc: totals("98024") },
  ], "сбор года модели 130", [late]);
  assert.deepEqual(result.ambiguous.map(row => row.document), ["sale:arch:2026:1"]);
  assert.deepEqual(result.differences.filter(row => row.explained === null).map(row => [row.period, row.title, row.book, row.calc]),
    [["2026", "расходы и амортизация (сбор года модели 130)", "667,89 €", "651,47 €"]]);
});

test("проверка 2 K2a: год книги остаётся красным по другой причине — «дважды» не говорится (судить нельзя)", () => {
  const correction: YearShift = { document: "sale:manual:1:0:rect:2:0", number: "DEAL/2027/R/1", title: "Cliente", bookYear: 2027, calcYear: 2026, minor: "-865", kind: "correction" };
  const result = reconcileIrpfYears([
    { year: 2026, book: totals("500000"), calc: totals("499135") },
    { year: 2027, book: totals("-881"), calc: totals("0") },
  ], "сбор года модели 130", [correction]);
  assert.deepEqual(result.differences.filter(row => row.explained === null).map(row => [row.period, row.book, row.calc]), [["2027", "−8,81 €", "0,00 €"]]);
  assert.deepEqual(result.ambiguous.map(row => [row.calcYear, row.text.includes("дважды")]), [[2026, false]]);
});
