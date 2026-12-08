// Small slice 8, item 1 (review of K2b stage 3, finding 1): the IRPF of the books against the calculation by quarter, as
// model 130 counts it (cumulative from 1 January). A year whose sum agrees while the books put an income in another
// quarter is red — with the quarter and the document. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BookLine } from "../../src/core/books/model.ts";
import { reconcileIrpfQuarters } from "../../src/core/books/reconcile.ts";

const income = (document: string, date: string, minor: string): BookLine => ({ book: "issued", document, number: "DEAL/2026/1", title: "Cobro · Cliente",
  counterparty: null, operationOn: date, period: { year: 2026, quarter: Math.ceil(Number(date.slice(5, 7)) / 3) }, currency: "EUR", vat: null,
  irpf: { minor, date } } as unknown as BookLine);
const calcRow = (id: string, date: string, minor: string) => ({ id, date, minor, description: `Поступление · ${id}` });
const quarter = (q: number, bookIncome: string, calcIncome: string) => ({ quarter: q, book: { incomeMinor: bookIncome, expensesMinor: "0" },
  calc: { incomeMinor: calcIncome, expensesMinor: "0" }, held: [] });

test("доход книги в III вместо IV: год сходится, квартал III — красное с документом и кварталом", () => {
  const lines = [income("income:a", "2026-08-10", "640000"), income("income:b", "2026-09-30", "100000")];
  const calc = [calcRow("op-a", "2026-08-10", "640000"), calcRow("op-b", "2026-10-02", "100000")];
  const rows = reconcileIrpfQuarters({ year: 2026, source: "прежний расчёт 130", lines, calcIncome: calc, today: "2026-12-21",
    quarters: [quarter(1, "0", "0"), quarter(2, "0", "0"), quarter(3, "740000", "640000")] });
  assert.deepEqual(rows.map(row => [row.period, row.document, row.title, row.book, row.calc, row.explained]), [
    ["III квартал 2026", null, "доход с 1 января до конца III квартала (прежний расчёт 130)", "7 400,00 €", "6 400,00 €", null],
    ["III квартал 2026", "income:b", "доход документа «Cobro · Cliente · счёт № DEAL/2026/1» в III квартале (прежний расчёт 130)", "1 000,00 €", "0,00 €", null],
    ["IV квартал 2026", "op-b", "доход документа «Поступление · op-b» в IV квартале (прежний расчёт 130)", "0,00 €", "1 000,00 €", null],
  ]);
});

test("тот же квартал — различий нет", () => {
  const lines = [income("income:a", "2026-08-10", "640000"), income("income:b", "2026-10-02", "100000")];
  const calc = [calcRow("op-a", "2026-08-10", "640000"), calcRow("op-b", "2026-10-02", "100000")];
  assert.deepEqual(reconcileIrpfQuarters({ year: 2026, source: "прежний расчёт 130", lines, calcIncome: calc, today: "2026-12-21",
    quarters: [quarter(1, "0", "0"), quarter(2, "0", "0"), quarter(3, "640000", "640000")] }), []);
});

test("свойство: 2 000 историй — без мутации различий нет; доход книги в другом квартале того же года — красное с документом", () => {
  let state = 20261208;
  const int = (n: number) => Math.floor((state = state * 48271 % 2147483647) / 2147483647 * n);
  const day = (quarter: number) => `2026-${String((quarter - 1) * 3 + 1 + int(3)).padStart(2, "0")}-${String(1 + int(28)).padStart(2, "0")}`;
  const today = "2026-12-21";
  const ends = ["2026-03-31", "2026-06-30", "2026-09-30"];
  const sum = (dates: readonly { date: string; minor: string }[], end: string) =>
    dates.filter(row => row.date <= end).reduce((total, row) => total + BigInt(row.minor), 0n).toString();
  let moved = 0;
  for (let history = 0; history < 2000; history++) {
    const docs = Array.from({ length: 1 + int(6) }, (_, n) => ({ n, date: day(1 + int(4)), minor: String((1 + int(500_000)) * 100) }));
    const calc = docs.map(doc => calcRow(`op-${doc.n}`, doc.date, doc.minor));
    const at = int(docs.length);
    const target = 1 + int(4);
    const mutate = history % 2 === 1 && Number(docs[at].date.slice(5, 7)) !== (target - 1) * 3 + 1;
    const bookDocs = docs.map(doc => mutate && doc.n === at ? { ...doc, date: `2026-${String((target - 1) * 3 + 1).padStart(2, "0")}-15` } : doc);
    if (mutate && Math.ceil(Number(docs[at].date.slice(5, 7)) / 3) === target) continue;
    const lines = bookDocs.map(doc => income(`income:${doc.n}`, doc.date, doc.minor));
    const quarters = ends.map((end, index) => quarter(index + 1, sum(bookDocs, end), sum(docs, end)));
    const rows = reconcileIrpfQuarters({ year: 2026, source: "прежний расчёт 130", lines, calcIncome: calc, today, quarters });
    if (!mutate) {
      assert.deepEqual(rows, [], `история ${history}`);
      continue;
    }
    moved++;
    // The year's sum is the same; the quarter of the moved document differs: red, the document named in its quarter.
    assert.ok(rows.some(row => row.explained === null && row.document === `income:${at}`), `история ${history}`);
  }
  assert.ok(moved > 500, String(moved));
});
