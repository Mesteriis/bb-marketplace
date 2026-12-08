// Small slice 7, item 3 (review of K2b, «отдельно»): a purchase of IV 2026 entered after the 130 of IV was filed. The 130 is a
// payment on account (pago fraccionado, art. 99 LIRPF / art. 109–110 RIRPF): its filed quarter keeps the rows it was filed with.
// Model 100 is the year's return — the activity's net income of the whole year (art. 28 LIRPF), the filed 130 payments
// taken off it — so it counts the purchase. Was: model 100 expenses 0,00; now 200,00; the 130 target as before. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settlementStand } from "../settlements/fixture.ts";

test("покупка IV 2026 после поданной 130 IV: модель 100 — расходы 200,00 (было 0,00), цель 130 и поданный квартал прежние", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-10-10", amount: "7744.00" }], "2026-10-05T10:00:00Z");
  const invoice = await stand.issue("2026-10-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  await stand.travel("2027-01-20");
  await stand.call("taxArchive.add", { kind: "period", id: "p4", taxpayerId: "biz", year: 2026, code: "4T" });
  await stand.call("taxArchive.add", { kind: "document", id: "d4", periodId: "p4", name: "130-4T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await stand.call("taxArchive.add", { kind: "declaration", id: "decl4", periodId: "p4", model: "130", formVersion: "2026", documentId: "d4", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "late", supplier: "SYNTHTOOLS SL", category: "other",
    date: "2026-11-20", minor: "24200", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  await stand.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "late", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-9" });
  const annual = await stand.call("irpf.annual", { year: 2026 });
  const target = (await stand.call("cashflow.view")).taxTarget;
  const deductions = await stand.call("irpf.deductions", { year: 2026 });
  assert.deepEqual({ annual: [annual.incomeMinor, annual.expensesMinor], target: [target.year, target.incomeMinor, target.expensesMinor],
    afterFiling: deductions.afterFiling.map((row: { quarter: number; differenceMinor: string }) => [row.quarter, row.differenceMinor]) },
  { annual: ["640000", "20000"], target: [2026, "640000", "0"], afterFiling: [[4, "20000"]] });
});
