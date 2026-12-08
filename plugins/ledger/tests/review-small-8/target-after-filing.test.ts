// Small slice 8, items 5 and 6 (review 2 of small slice 7, findings 1 and 2): a purchase 300,00 dated in the filed third
// quarter moved to the fourth after the filing. The open quarter counts it once (300,00 in IV); the target's list showed
// it twice (the filed row of III and the live row of IV: 600,00), and its line said «внесённые» for a cost taken out.
// Stand: invoice 6 400,00 paid 10.08, 130 III filed and paid 1 216,00. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { afterFilingText } from "../../src/ui/cashflow/model.ts";
import { settlementStand } from "../settlements/fixture.ts";

const expense = { projectId: "_general", id: "move", supplier: "SYNTHTOOLS SL", category: "other", date: "2026-09-15", minor: "36300", currency: "EUR",
  basis: "Licencia (sintética)", vat: { baseMinor: "30000", rate: "21", vatMinor: "6300" } };

async function filedWithPurchase(t: Parameters<typeof settlementStand>[0]) {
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
  return s;
}

test("перенос покупки 300,00 из поданного III в IV: в списке цели один раз — 300,00 (было 600,00); подпись — «изменённые после подачи»", async t => {
  const s = await filedWithPurchase(t);
  await s.call("expenses.update", { projectId: "_general", expenseId: "move", expense: { ...expense, date: "2026-10-20" } });
  const target = (await s.call("cashflow.view")).taxTarget;
  // Was: "60000" and «…расходы, внесённые после подачи 130 за III квартал: −300,00 €».
  assert.deepEqual([target.expensesMinor, afterFilingText(target)],
    ["30000", ["Оценка учитывает расходы, изменённые после подачи 130 за III квартал: −300,00 €"]]);
});

test("покупка, внесённая в поданный III после подачи: подпись прежняя — «внесённые после подачи»", async t => {
  const s = await filedWithPurchase(t);
  await s.call("expenses.create", { clientId: null, expense: { ...expense, id: "late", minor: "24200", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "late", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-9" });
  const target = (await s.call("cashflow.view")).taxTarget;
  assert.deepEqual(afterFilingText(target), ["Оценка учитывает расходы, внесённые после подачи 130 за III квартал: 200,00 €"]);
});

// Review of small slice 8, finding 1: the shown sum (a document once) reached the books' reconciliation through
// `yearTotals`, while its explanation «поданная 130…» is counted from the calculation's own rows — a false red. The
// reconciliation reads the calculation's sum as on ee87d5c9; only the screen shows the document once.
test("перенос покупки 300,00 в IV и поздний расход 200,00 в III: сверка «Сходятся» с объяснением, показ 300,00 (состав подачи), оценки прежние", async t => {
  const s = await filedWithPurchase(t);
  await s.call("expenses.create", { clientId: null, expense: { ...expense, id: "late", minor: "24200", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "late", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-9" });
  await s.call("expenses.update", { projectId: "_general", expenseId: "move", expense: { ...expense, date: "2026-10-20" } });
  const reconcile = await s.call("books.reconcile");
  const rows = reconcile.differences.filter((row: any) => row.area === "IRPF").map((row: any) => [row.title, row.book, row.calc, row.explained !== null]);
  // Was: ok false, «расходы и амортизация (сбор года модели 130)» 500,00 / 300,00 unexplained.
  assert.deepEqual([reconcile.ok, rows.filter((row: any[]) => !row[3])], [true, []]);
  assert.deepEqual(rows.find((row: any[]) => row[0] === "расходы и амортизация (сбор года модели 130)"),
    ["расходы и амортизация (сбор года модели 130)", "500,00 €", "600,00 €", true]);
  const target = (await s.call("cashflow.view")).taxTarget;
  assert.deepEqual([target.expensesMinor, target.quarters.filter((row: any) => row.quarter >= 3).map((row: any) => [row.quarter, row.filedMinor, row.estimateMinor])],
    ["30000", [[3, "121600", "115900"], [4, null, "0"]]]);
  assert.equal((await s.call("irpf.annual", { year: 2026 })).expensesMinor, "50000");
});
