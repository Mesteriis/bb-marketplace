// Review of small slice 7, finding 2: model 130 is cumulative from 1 January (RIRPF 110.1.a: «el rendimiento neto
// correspondiente al período de tiempo transcurrido desde el primer día del año hasta el último día del trimestre»). The
// open quarter counts the year's costs as they are now — a purchase dated in the filed third quarter and entered after it
// was filed too; the filed quarter keeps its sum and its rows, the change is listed «после подачи».
// Stand: invoice 6 400,00 paid 10.08, invoice 1 000,00 paid 10.10, 130 III filed and paid 1 216,00 on 15.10 (simplified
// direct estimation, 20 %; hard-to-justify costs 5 % to the third quarter, 10 % in the fourth of 2026 — so a euro of net
// moves IV by 0,18). Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { afterFilingText } from "../../src/ui/cashflow/model.ts";
import { settlementStand } from "../settlements/fixture.ts";

async function stand(t: Parameters<typeof settlementStand>[0], more: { id: string; date: string; amount: string }[] = []) {
  const s = await settlementStand(t, [{ id: "r1", date: "2026-08-10", amount: "7744.00" }, { id: "r2", date: "2026-10-10", amount: "1210.00" }, ...more],
    "2026-08-05T10:00:00Z");
  const third = await s.issue("2026-08-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await s.pay("r1", [{ invoiceId: third.id, minor: "774400" }]);
  return { s, third };
}
async function fileThird(s: Awaited<ReturnType<typeof stand>>["s"]) {
  for (const record of [
    { kind: "period", id: "p3", taxpayerId: "biz", year: 2026, code: "3T" },
    { kind: "document", id: "f3", periodId: "p3", name: "130-3T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: "2026-10-15" },
    { kind: "declaration", id: "d3", periodId: "p3", model: "130", formVersion: "2026", documentId: "f3", filingYear: 2026, filingDueOn: null,
      directDebitDueOn: null, deadlineSource: null },
    { kind: "payment", id: "pay3", periodId: "p3", declarationId: "d3", documentId: "f3", paidOn: "2026-10-15", minor: "121600", reference: "Recibo" },
  ]) await s.call("taxArchive.add", record);
}
async function latePurchase(s: Awaited<ReturnType<typeof stand>>["s"]) {
  await s.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "late", supplier: "SYNTHTOOLS SL", category: "other",
    date: "2026-09-15", minor: "24200", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "late", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-9" });
}
const quarters = async (s: Awaited<ReturnType<typeof stand>>["s"]) => (await s.call("cashflow.view")).taxTarget.quarters
  .filter((row: { quarter: number }) => row.quarter >= 3).map((row: any) => [row.quarter, row.filedMinor, row.estimateMinor]);

test("покупка III, внесённая после подачи 130 III: оценка 130 за IV 116,00 → 80,00; III — 1 216,00, как подана; «после подачи» — 200,00", async t => {
  const { s } = await stand(t);
  await s.travel("2026-10-15");
  const fourth = await s.issue("2026-10-05", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  await s.pay("r2", [{ invoiceId: fourth.id, minor: "121000" }]);
  await fileThird(s);
  // IV: 20 % × 90 % × 7 400,00 − 1 216,00 = 116,00.
  assert.deepEqual(await quarters(s), [[3, "121600", "121600"], [4, null, "11600"]]);
  await latePurchase(s);
  // Was: [4, null, "11600"] — the purchase reached model 100 only. Now IV takes it: 20 % × 90 % × 200,00 = 36,00 less.
  // III keeps its filed sum and its estimate of the filed rows.
  assert.deepEqual(await quarters(s), [[3, "121600", "121600"], [4, null, "8000"]]);
  assert.deepEqual((await s.call("irpf.deductions", { year: 2026 })).afterFiling.map((row: any) => [row.quarter, row.differenceMinor]), [[3, "20000"]]);
  assert.deepEqual([(await s.call("irpf.annual", { year: 2026 })).expensesMinor], ["20000"]);
  // The target says it once, beside its list of the filed composition (review of small slice 7, the owner's request).
  const target = (await s.call("cashflow.view")).taxTarget;
  assert.deepEqual([target.afterFiling, afterFilingText(target)], [[{ quarter: 3, minor: "20000" }],
    ["Оценка учитывает расходы, внесённые после подачи 130 за III квартал: 200,00\u00a0€"]]);
});

test("без поздних расходов в поданном квартале подписи нет", async t => {
  const { s } = await stand(t);
  await s.travel("2026-10-15");
  await fileThird(s);
  const target = (await s.call("cashflow.view")).taxTarget;
  assert.deepEqual([target.afterFiling ?? null, afterFilingText(target)], [null, []]);
});

test("доход III, полученный и привязанный после подачи 130 III: уже входит в накопительную IV (как было) — +18,00", async t => {
  const { s } = await stand(t, [{ id: "r3", date: "2026-09-25", amount: "121.00" }]);
  await s.travel("2026-09-02");
  const late = await s.issue("2026-09-01", [{ description: "Консультации", minor: "10000", vat: "domestic" }]);
  await s.travel("2026-10-15");
  const fourth = await s.issue("2026-10-05", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  await s.pay("r2", [{ invoiceId: fourth.id, minor: "121000" }]);
  await fileThird(s);
  assert.deepEqual(await quarters(s), [[3, "121600", "121600"], [4, null, "11600"]]);
  await s.pay("r3", [{ invoiceId: late.id, minor: "12100" }]);
  // 20 % × 90 % × 100,00 = 18,00 more in IV, before the slice as after (art. 110.1.a RIRPF). III keeps its filed 1 216,00;
  // K3b (discrepancy 9): its estimate counts the income the filing fixed — 1 216,00, no longer 1 235,00 (20 % × 95 % ×
  // 6 500,00) — and the late income is said «после подачи» (tests/periods/income-snapshot.test.ts).
  assert.deepEqual(await quarters(s), [[3, "121600", "121600"], [4, null, "13400"]]);
  assert.deepEqual((await s.call("cashflow.view")).taxTarget.afterFiling, [{ quarter: 3, minor: "10000", kind: "income" }]);
});

test("закрытый год не меняется: покупка 2026, внесённая после закрытия, — модель 100 и вычеты 2026 прежние", async t => {
  const { s } = await stand(t);
  await s.travel("2026-10-15");
  await fileThird(s);
  await s.travel("2027-02-02");
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), closed: true });
  const before = await s.call("irpf.annual", { year: 2026 });
  await latePurchase(s);
  const after = await s.call("irpf.annual", { year: 2026 });
  assert.deepEqual([after.incomeMinor, after.expensesMinor, after.resultMinor], [before.incomeMinor, before.expensesMinor, before.resultMinor]);
  assert.equal(after.expensesMinor, "0");
});

test("то же при критерии начисления (книги цель не читают): оценка IV 116,00 → 80,00, III как подана", async t => {
  const { s } = await stand(t);
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "accrual" });
  await s.travel("2026-10-15");
  const fourth = await s.issue("2026-10-05", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  await s.pay("r2", [{ invoiceId: fourth.id, minor: "121000" }]);
  await fileThird(s);
  assert.deepEqual(await quarters(s), [[3, "121600", "121600"], [4, null, "11600"]]);
  await latePurchase(s);
  assert.deepEqual(await quarters(s), [[3, "121600", "121600"], [4, null, "8000"]]);
});
