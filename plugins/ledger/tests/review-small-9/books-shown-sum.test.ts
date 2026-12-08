// Small slice 9, item 4 (review 2 of small slice 8, finding 2): after a filed document moved to an open quarter, the books'
// line «сбор года модели 130» shows the calculation's sum with the filed rows (600,00) while «Кешфлоу» shows the year's
// costs with the document once (300,00 + …). The explanation says which sum it is, so two «calculations» do not read as
// a contradiction. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settlementStand } from "../settlements/fixture.ts";

const expense = { projectId: "_general", id: "move", supplier: "SYNTHTOOLS SL", category: "other", date: "2026-09-15", minor: "36300", currency: "EUR",
  basis: "Licencia (sintética)", vat: { baseMinor: "30000", rate: "21", vatMinor: "6300" } };

test("перенос покупки 300,00 из поданного III и поздний расход 200,00: строка книг называет сумму расчёта и показ «Кешфлоу»", async t => {
  const s = await settlementStand(t, [{ id: "r1", date: "2026-08-10", amount: "7744.00" }], "2026-08-05T10:00:00Z");
  const invoice = await s.issue("2026-08-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  await s.travel("2026-09-20");
  await s.call("expenses.create", { clientId: null, expense });
  await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "move", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-1" });
  await s.travel("2026-10-15");
  for (const record of [
    { kind: "period", id: "p3", taxpayerId: "biz", year: 2026, code: "3T" },
    { kind: "document", id: "f3", periodId: "p3", name: "130-3T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: "2026-10-15" },
    { kind: "declaration", id: "d3", periodId: "p3", model: "130", formVersion: "2026", documentId: "f3", filingYear: 2026, filingDueOn: null,
      directDebitDueOn: null, deadlineSource: null },
    { kind: "payment", id: "pay3", periodId: "p3", declarationId: "d3", documentId: "f3", paidOn: "2026-10-15", minor: "121600", reference: "Recibo" },
  ]) await s.call("taxArchive.add", record);
  await s.travel("2026-10-25");
  await s.call("expenses.create", { clientId: null, expense: { ...expense, id: "late", minor: "24200", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "late", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-9" });
  await s.call("expenses.update", { projectId: "_general", expenseId: "move", expense: { ...expense, date: "2026-10-20" } });
  const reconcile = await s.call("books.reconcile");
  const row = reconcile.differences.find((item: any) => item.title === "расходы и амортизация (сбор года модели 130)");
  assert.deepEqual([reconcile.ok, row.book, row.calc], [true, "500,00 €", "600,00 €"]);
  // Was: only «поданная 130 за III квартал…».
  assert.ok(row.explained.endsWith("; «Расчёт показывает» — сумма расчёта со строками поданных кварталов (600,00 €); «Кешфлоу» показывает расходы года "
    + "с документом, перенесённым после подачи, один раз (300,00 €)"), row.explained);
  assert.equal((await s.call("cashflow.view")).taxTarget.expensesMinor, "30000");
});
