// Calculation defects found by the books (small slice 5), item 3: a purchase with a share of business use is an expense of
// the activity only in that share — whatever its IVA regime. For a service or a supply this is the owner's estimate, the
// accountant confirms (review of the slice, finding 1: art. 22.3 RIRPF speaks of elements, and forbids it for indivisible
// ones — a fixed asset keeps its whole cost, business-share-assets.test.ts). Before, only a Spanish invoice (es_vat) took the
// share into the IRPF expense; a reverse charge (EU, third countries), an EU supplier's IVA and a purchase without an invoice
// went whole. 303 does not change: the self-assessment is whole, the deduction by the share (art. 95 LIVA). Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settlementStand } from "../settlements/fixture.ts";

const reverse = { baseMinor: "50000", rate: "0", vatMinor: "0" };
const charged = { baseMinor: "50000", rate: "21", vatMinor: "10500" };
// [regime, vat of the expense, its sum, IRPF expense before, IRPF expense now, 303 row: base, output, deductible]
const cases: [string, object, string, string, string, string[]][] = [
  ["eu_reverse", reverse, "50000", "50000", "25000", ["eu_services", "50000", "10500", "5250"]],
  ["foreign_reverse", reverse, "50000", "50000", "25000", ["isp", "50000", "10500", "5250"]],
  ["eu_charged", charged, "60500", "60500", "30250", ["eu_charged", "60500", "0", "0"]],
  ["no_invoice", charged, "60500", "60500", "30250", ["no_invoice", "60500", "0", "0"]],
  ["es_vat", charged, "60500", "25000", "25000", ["es_vat", "25000", "0", "5250"]],
];

for (const [regime, vat, minor, before, now, row303] of cases) test(`3. ${regime} с долей 50 %: расход IRPF ${before} → ${now}; 303 прежняя`, async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "e1", supplier: "SYNTH LTD", category: "other",
    date: "2026-11-20", minor, currency: "EUR", basis: "Factura", vat: { ...vat, businessPercent: 50 } } });
  const country = regime.startsWith("eu") ? "IE" : regime === "foreign_reverse" ? "US" : "ES";
  await stand.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "e1", regime, supplierName: "Synth", country,
    vatNumber: country === "IE" ? "IE9999999W" : null, reference: "R-1" });
  const deductions = (await stand.call("irpf.deductions", { year: 2026 })).rows.map((row: { irpfMinor: string }) => row.irpfMinor);
  const quarter = (await stand.call("spainTax.quarter", { year: 2026, quarter: 4 })).rows
    .map((row: { treatment: string; baseMinor: string; outputMinor: string; deductibleMinor: string }) => [row.treatment, row.baseMinor, row.outputMinor, row.deductibleMinor]);
  const target = (await stand.call("cashflow.view")).taxTarget.expensesMinor;
  const annual = (await stand.call("irpf.annual", { year: 2026 })).expensesMinor;
  assert.deepEqual({ deductions, target, annual, quarter }, { deductions: [now], target: now, annual: now, quarter: [row303] });
});

test("3. без доли — расход целиком, как было", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "e1", supplier: "SYNTH LTD", category: "other",
    date: "2026-11-20", minor: "50000", currency: "EUR", basis: "Factura", vat: reverse } });
  await stand.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "e1", regime: "eu_reverse", supplierName: "Synth", country: "IE",
    vatNumber: "IE9999999W", reference: "R-1" });
  assert.deepEqual((await stand.call("irpf.deductions", { year: 2026 })).rows.map((row: { irpfMinor: string }) => row.irpfMinor), ["50000"]);
});
