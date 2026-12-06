// Tax audit № 2 (LIVA art. 99.Cinco): an IVA refund asked for in a filed 303 is not compensated again in the next quarter.
import assert from "node:assert/strict";
import { test } from "node:test";
import { vatQuarter, type VatExpense, type VatSale } from "../../src/core/spain-tax/quarter.ts";

const sale = (minor: string): VatSale => ({ id: "s1", number: "1", date: "2027-02-15", client: { id: "es", name: "Cliente Síntesis S.L.", country: "ES",
  taxKind: "es_business" }, currency: "EUR", minor });
const box = (result: ReturnType<typeof vatQuarter>, code: string) => result.boxes.find(row => row.box === code)?.minor ?? null;
const q1 = (filed: Parameters<typeof vatQuarter>[0]["filed"]) => vatQuarter({ year: 2027, quarter: 1, sales: [sale("1000000")], expenses: [] as VatExpense[],
  debits: [], decisions: new Map(), invoices: new Map(), filed });

test("4T −1 000 € с запрошенным возвратом: в 1T начислено 2 100 € — 110 = 0, 71 = 2 100 €", () => {
  const result = q1([{ year: 2026, quarter: 4, resultMinor: "-100000", pendingMinor: "0", outcome: "refund" }]);
  assert.deepEqual(["27", "110", "78", "71"].map(code => box(result, code)), ["210000", "0", "0", "210000"]);
  assert.match(result.carry.note, /возврат запрошен — не переносится \(ст\. 99\.Cinco LIVA\)/u);
});

test("4T −1 000 € a compensar: перенос 1 000 €, 71 = 1 100 €", () => {
  const result = q1([{ year: 2026, quarter: 4, resultMinor: "-100000", pendingMinor: "0", outcome: "compensate" }]);
  assert.deepEqual(["110", "78", "71"].map(code => box(result, code)), ["100000", "100000", "110000"]);
});

test("вид результата не указан: перенос как прежде, с предупреждением «не задано — ждёт бухгалтера»", () => {
  const result = q1([{ year: 2026, quarter: 4, resultMinor: "-100000", pendingMinor: "0" }]);
  assert.deepEqual(["110", "71"].map(code => box(result, code)), ["100000", "110000"]);
  assert.ok(result.issues.some(issue => /Вид результата поданной 303 за IV квартал 2026 не задан/u.test(issue)));
});
