// Review of small slice 7, finding 1: an unconfirmed purchase with a share of business use (art. 95 LIVA). The calculation
// takes the share of the invoice by its hint (base and IVA to deduct), the books keep the whole sum as the base without IVA.
// Explained is exactly what the calculation names — the invoice it read, its share and the IVA to deduct by the hint;
// a cent more on either side stays red. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BookLine } from "../../src/core/books/model.ts";
import { reconcileVat, type VatCalc } from "../../src/core/books/reconcile.ts";
import { settlementStand } from "../settlements/fixture.ts";

const explained = "режим счёта не подтверждён владельцем: расчёт берёт его по подсказке и долю делового использования 50 % (ст. 95 LIVA), "
  + "книга — всю сумму без IVA — укажите режим в «Налогах Испании»";

test("RPC: покупка 200,00 + 42,00 с долей 50 % без подтверждённого режима — «Сходятся» с подписью (было: красное)", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "7744.00" }]);
  const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "hint", supplier: "SYNTHTOOLS SL", category: "other",
    date: "2026-12-01", minor: "24200", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200", businessPercent: 50 } } });
  const reconcile = await stand.call("books.reconcile");
  const vat = reconcile.differences.filter((row: any) => row.area === "303").map((row: any) => [row.title, row.book, row.calc, row.explained]);
  // The calculation's own selection (the transition) compares the same document: each row is the same, explained.
  assert.deepEqual([...new Set<string>(vat.map((row: string[]) => JSON.stringify(row)))].map(row => JSON.parse(row)),
    [["SYNTHTOOLS SL", "база 242,00 €, IVA 0,00 €", "база 100,00 €, IVA 0,00 €, к вычету 21,00 €", explained]]);
  assert.equal(reconcile.ok, true);
});

const document = "purchase:hint";
const book = (base: string): BookLine => ({ book: "received", document, number: null, title: "SYNTHTOOLS SL", counterparty: null,
  operationOn: "2026-12-01", period: { year: 2026, quarter: 4 }, currency: "EUR",
  vat: { treatment: "unclassified", baseMinor: base, rate: "0", quotaMinor: "0", deductibleMinor: "0", boxes: [] }, irpf: null } as unknown as BookLine);
const calc = (base: string, deductible: string): VatCalc => ({ period: { year: 2026, quarter: 4 }, changed: [], apart: [], amendments: [],
  rows: [{ key: document, title: "SYNTHTOOLS SL", hint: true, baseMinor: base, vatMinor: "0", deductibleMinor: deductible,
    share: { percent: 50, baseMinor: "20000", vatMinor: "4200" } }] });
const seen = (lines: BookLine[], calcs: VatCalc[]) => reconcileVat(lines, calcs).map(row => row.explained);

test("ядро: доля 50 % без дефекта — объяснено; +0,01 в книге, в базе или в вычете расчёта — красное", () => {
  assert.deepEqual(seen([book("24200")], [calc("10000", "2100")]), [explained]);
  assert.deepEqual(seen([book("24201")], [calc("10000", "2100")]), [null]);
  assert.deepEqual(seen([book("24200")], [calc("10001", "2100")]), [null]);
  assert.deepEqual(seen([book("24200")], [calc("10000", "2101")]), [null]);
  // The book holding only the share (121,00), not the whole sum: red as well.
  assert.deepEqual(seen([book("12100")], [calc("10000", "2100")]), [null]);
});
