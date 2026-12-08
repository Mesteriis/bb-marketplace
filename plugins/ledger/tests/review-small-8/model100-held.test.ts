// Small slice 8, item 2 (review of K2b stage 3, finding 4): with a filed 130 of the fourth quarter, a purchase whose IVA
// regime is not confirmed made model 100 red «книга больше на 42,00». Model 100 counts the year as it is now (small slice 7):
// the filed 130 explains nothing there; the hint's IVA does — said from the calculation, not red. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settlementStand } from "../settlements/fixture.ts";

test("поданная 130 IV, затем неподтверждённая покупка 200,00 + 42,00 IV: модель 100 — объяснено подсказкой IVA, «Сходятся»", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-10-10", amount: "7744.00" }], "2026-10-05T10:00:00Z");
  const invoice = await stand.issue("2026-10-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  await stand.travel("2027-01-20");
  await stand.call("taxArchive.add", { kind: "period", id: "p4", taxpayerId: "biz", year: 2026, code: "4T" });
  await stand.call("taxArchive.add", { kind: "document", id: "d4", periodId: "p4", name: "130-4T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await stand.call("taxArchive.add", { kind: "declaration", id: "decl4", periodId: "p4", model: "130", formVersion: "2026", documentId: "d4", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  // Entered after the filing: the filed quarter keeps its rows, model 100 counts the purchase.
  await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "hint", supplier: "SYNTHTOOLS SL", category: "other",
    date: "2026-11-02", minor: "24200", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  const reconcile = await stand.call("books.reconcile");
  const model100 = reconcile.differences.filter((row: any) => row.title.includes("модель 100")).map((row: any) => [row.title, row.book, row.calc, row.explained]);
  // Was: red, explained null.
  assert.deepEqual(model100, [["расходы и амортизация (модель 100)", "242,00 €", "200,00 €",
    "режим IVA покупки не подтверждён: расход — по подсказке расчёта (303 вычитает IVA по ней), книга больше на 42,00 €"]]);
  assert.equal(reconcile.ok, true);
});
