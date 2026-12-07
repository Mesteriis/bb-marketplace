// K2b, stage 2, the one changed figure (owner's decision, dispatch-small-7 item 3): a negative amount in another currency at
// the owner's rate. −2 893,52 USD × 0,9234 = −2 671,876368 € — the nearest cent is −2 671,88. The former calculation added
// half a cent and truncated (−2 671,87): an arithmetic error for a negative amount, not a rule of the norm. The calculation
// now rounds half a cent away from zero, as the books do: both give −2 671,88, and 303 reads the row from the books.
import assert from "node:assert/strict";
import { test } from "node:test";
import { purchaseAmounts, purchaseEuro } from "../../src/core/books/amounts.ts";
import type { PurchaseDocument } from "../../src/core/books/documents.ts";
import { vatQuarter } from "../../src/core/spain-tax/quarter.ts";
import { vatQuarter as formerVatQuarter } from "../support/former-vat-quarter.ts";

const expense = { projectId: "_general", expenseId: "e0", supplier: "PROVEEDOR 0 SL", basis: "factura", vat: null, date: "2026-10-26", currency: "USD",
  minor: "-289352", category: "other", debit: null, fx: { rate: "0.9234", on: "2026-10-01", source: "Banco de España" } };
const input = { year: 2026, quarter: 4, sales: [], expenses: [expense], debits: [], decisions: new Map(), filed: [],
  invoices: new Map([["_general\u0000e0", { projectId: "_general", expenseId: "e0", regime: "eu_reverse" as const, supplierName: "Proveedor 0 Ltd", country: "IE",
    vatNumber: "IE1234567X", reference: "F-0" }]]) };
const document: PurchaseDocument = { key: "purchase:e0", kind: "expense", title: "PROVEEDOR 0 SL", number: null, date: "2026-10-26", supplier: null, minor: "-289352",
  currency: "USD", euro: { fxRate: "0.9234" }, vat: null, regime: "eu_reverse", basis: "invoice", compensation: null, asset: null,
  placed: { period303: { year: 2026, quarter: 4 }, date303: null } };

test("K2b, этап 2: возврат −2 893,52 USD по курсу 0,9234 — было −2 671,87 (прежний расчёт), стало −2 671,88 (расчёт и книга); квота −561,09 → −561,09", () => {
  const book = purchaseAmounts(document, purchaseEuro(document)!);
  assert.deepEqual([book.baseMinor, book.quotaMinor], ["-267188", "-56109"]);
  const was = formerVatQuarter(input).rows[0];
  assert.deepEqual([was.baseMinor, was.outputMinor], ["-267187", "-56109"]);
  // The calculation on its own (the former path, a filed quarter's live rows) and 303 reading the books give one figure.
  const own = vatQuarter(input).rows[0];
  assert.deepEqual([own.baseMinor, own.outputMinor], ["-267188", "-56109"]);
  const now = vatQuarter({ ...input, books: new Map([["purchase:e0", { ...book, boxes: book.boxes }]]) });
  assert.deepEqual([now.rows[0].baseMinor, now.rows[0].outputMinor, now.calculationRows], ["-267188", "-56109", []]);
  assert.deepEqual(now.boxes.filter(box => box.box === "10" || box.box === "11").map(box => box.minor), ["-267188", "-56109"]);
});

test("K2b, этап 2: положительная сумма в валюте не меняется — 2 893,52 USD × 0,9234 = 2 671,88 и было, и стало", () => {
  const positive = { ...input, expenses: [{ ...expense, minor: "289352" }] };
  assert.equal(formerVatQuarter(positive).rows[0].baseMinor, "267188");
  assert.equal(vatQuarter(positive).rows[0].baseMinor, "267188");
});

// A quarter filed before the fix keeps the figures it was filed with (−2 671,87): its composition is not counted again.
// What the calculation counts now differs by one cent — listed apart in «После подачи», never applied.
test("K2b, этап 2: 303 IV, поданная с −2 671,87 до исправления, — графы как поданы (−2 671,87), в «После подачи» изменение −0,01", async () => {
  const { applyFiledVat } = await import("../../src/core/spain-tax/filed-period.ts");
  const filed = formerVatQuarter(input);
  const view = applyFiledVat(vatQuarter(input), { at: "2027-01-20T10:00:00.000Z", view: filed, reason: "declaration", filedResultMinor: null, recorded: true });
  assert.deepEqual(view.boxes.filter(box => box.box === "10" || box.box === "11").map(box => box.minor), ["-267187", "-56109"]);
  assert.equal(view.rows[0].baseMinor, "-267187");
  assert.deepEqual(view.afterFiling?.rows.map(row => [row.id, row.baseMinor, row.vatMinor]), [["e0", "-1", "0"]]);
});
