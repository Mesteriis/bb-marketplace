// Small slice 7, item 7: the one changed figure of K2b stage 2 (a negative amount in another currency) for IRPF.
// −2 893,52 USD × 0,9234 = −2 671,876368 € — the nearest cent is −2 671,88; the IRPF expense of the year is that.
// Through RPC the stand cannot make such a document: `expenses.create` refuses a negative sum, and a row written into the
// stand's database fails the output schema of `spainTax.quarter` (review of K2b stage 2, finding 4). So it is a core literal.
// Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { irpfDeductions } from "../../src/core/irpf/deductions.ts";

const expense = { projectId: "_general", expenseId: "e0", supplier: "PROVEEDOR 0 SL", basis: "factura", vat: null, date: "2026-10-26", currency: "USD",
  minor: "-289352", category: "other", debit: null, fx: { rate: "0.9234", on: "2026-10-01", source: "Banco de España" } };
const invoices = new Map([["_general\u0000e0", { projectId: "_general", expenseId: "e0", regime: "eu_reverse" as const, supplierName: "Proveedor 0 Ltd",
  country: "IE", vatNumber: "IE1234567X", reference: "F-0" }]]);

test("IRPF: возврат −2 893,52 USD по курсу 0,9234 — расход −2 671,88 (не −2 671,87)", () => {
  const view = irpfDeductions({ year: 2026, expenses: [expense], debits: [], outside: [], decisions: new Map(), invoices, assets: [], activityFrom: null });
  assert.deepEqual(view.rows.map(row => [row.id, row.quarter, row.irpfMinor]), [["e0", 4, "-267188"]]);
});
