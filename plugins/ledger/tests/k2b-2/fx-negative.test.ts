// K2b, stage 2, the known open point (spec §5): a negative amount in another currency at the owner's rate. The calculation
// rounds half a cent up (−2 671,875 → −2 671,87), the books away from zero (→ −2 671,88). Switching 303 to the books would
// move the figure by one cent: such a row keeps the calculation's amount, named `fx_negative`, until the owner decides.
import assert from "node:assert/strict";
import { test } from "node:test";
import { purchaseAmounts, purchaseEuro } from "../../src/core/books/amounts.ts";
import { vatQuarter } from "../../src/core/spain-tax/quarter.ts";
import { vatQuarter as formerVatQuarter } from "../support/former-vat-quarter.ts";

const expense = { projectId: "_general", expenseId: "e0", supplier: "PROVEEDOR 0 SL", basis: "factura", vat: null, date: "2026-10-26", currency: "USD",
  minor: "-289352", category: "other", debit: null, fx: { rate: "0.9234", on: "2026-10-01", source: "Banco de España" } };
const input = { year: 2026, quarter: 4, sales: [], expenses: [expense], debits: [], decisions: new Map(), filed: [],
  invoices: new Map([["_general\u0000e0", { projectId: "_general", expenseId: "e0", regime: "no_invoice" as const, supplierName: "Proveedor 0 SL", country: "ES",
    vatNumber: null, reference: "F-0" }]]) };

test("K2b, этап 2: возврат −2 893,52 USD по курсу 0,9234 — расчёт −2 671,87, книга −2 671,88; 303 остаётся −2 671,87 (fx_negative), вопрос владельцу", () => {
  const book = purchaseAmounts({ key: "purchase:e0", kind: "expense", title: "PROVEEDOR 0 SL", number: null, date: "2026-10-26", supplier: null, minor: "-289352",
    currency: "USD", euro: { fxRate: "0.9234" }, vat: null, regime: "no_invoice", basis: "invoice", compensation: null, asset: null,
    placed: { period303: { year: 2026, quarter: 4 }, date303: null } }, purchaseEuro({ kind: "expense", minor: "-289352", currency: "USD", euro: { fxRate: "0.9234" } } as never)!);
  assert.equal(book.baseMinor, "-267188");
  assert.equal(formerVatQuarter(input).rows[0].baseMinor, "-267187");
  const now = vatQuarter({ ...input, books: new Map([["purchase:e0", { ...book, boxes: book.boxes }]]) });
  assert.equal(now.rows[0].baseMinor, "-267187");
  assert.deepEqual(now.calculationRows, [{ key: "purchase:e0", reason: "fx_negative" }]);
});
