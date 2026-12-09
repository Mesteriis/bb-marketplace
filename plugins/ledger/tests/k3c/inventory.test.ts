// K3c, move 1: the writers that change a past period TODAY, pinned by literals of the current behaviour — a guard for the
// slices that will refuse them (spec §3 «K3c: опись писателей и правила»). Nothing here asserts a new rule: each literal
// is what ba110b43 does. Synthetic data; figures by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { recordFiling } from "../settlements/filing.ts";
import { settlementStand } from "../settlements/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
/** A purchase of 200,00 + 21 % IVA (42,00) dated in the third quarter, classified as Spanish IVA. */
async function latePurchase(s: Stand, id: string, date: string) {
  await s.call("expenses.create", { clientId: null, expense: { projectId: "_general", id, supplier: "SYNTHTOOLS SL", category: "other",
    date, minor: "24200", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: id, regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: `ST-${id}` });
}
/** The third quarter with one sale of 1 000,00 + 21 % IVA (210,00). */
async function thirdQuarter(t: Parameters<typeof settlementStand>[0]) {
  const s = await settlementStand(t, [], "2026-08-05T10:00:00Z");
  await s.issue("2026-08-05", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  await s.travel("2026-10-05");
  return s;
}
const result = async (s: Stand) => (await s.call("spainTax.quarter", { year: 2026, quarter: 3 })).resultMinor;

test("сегодня: квартал, закрытый без подачи, молча меняет 303 от покупки задним числом (210,00 → 168,00)", async t => {
  const s = await thirdQuarter(t);
  const preview = await s.call("periods.previewCloseQuarter", { year: 2026, quarter: 3 });
  await s.call("periods.closeQuarter", { year: 2026, quarter: 3, confirmation: preview.token });
  assert.equal(await result(s), "21000");
  await latePurchase(s, "late", "2026-09-10");
  // 210,00 − 42,00: no refusal, the closed quarter's 303 moved.
  assert.equal(await result(s), "16800");
});

test("сегодня: поданная 303 III держит состав, покупка задним числом — в «После подачи» (база 200,00, IVA 42,00)", async t => {
  const s = await thirdQuarter(t);
  await recordFiling(s.call, "303", 2026, 3, "2026-10-05");
  await latePurchase(s, "late", "2026-09-10");
  const view = await s.call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.equal(view.resultMinor, "21000");
  assert.deepEqual(view.afterFiling.rows.map((row: any) => [row.kind, row.date, row.baseMinor, row.vatMinor]), [["purchase", "2026-09-10", "20000", "4200"]]);
});

test("сегодня: средство с датой в периоде поданной 130 — отказ F11 с закрытой датой", async t => {
  const s = await thirdQuarter(t);
  for (const record of [
    { kind: "period", id: "p3", taxpayerId: "biz", year: 2026, code: "3T" },
    { kind: "document", id: "f3", periodId: "p3", name: "130-3T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: "2026-10-05" },
    { kind: "declaration", id: "d3", periodId: "p3", model: "130", formVersion: "2026", documentId: "f3", filingYear: 2026, filingDueOn: null,
      directDebitDueOn: null, deadlineSource: null },
  ]) await s.call("taxArchive.add", record);
  await assert.rejects(s.call("irpf.saveAsset", { id: null, title: "Монитор (синтетика)", group: "information", inServiceOn: "2026-08-05", isNew: true, source: null, costMinor: "45000" }),
    { message: "Период по 30.09.2026 закрыт (поданы декларации или год закрыт): средство с датой 05.08.2026 не добавить и не изменить — вычеты закрытого периода не меняются." });
});

test("сегодня: выпуск счёта датой квартала с записанной 303 — отказ F3 с первым днём открытого периода; квартал, закрытый без подачи, не держит", async t => {
  const s = await thirdQuarter(t);
  await recordFiling(s.call, "303", 2026, 3, "2026-10-05");
  await assert.rejects(s.issue("2026-09-30", [{ description: "Консультации", minor: "5000", vat: "domestic" }], {}, false),
    { message: "III квартал 2026 подан (303): счёт выпускается датой открытого периода — не раньше 01.10.2026." });
});

test("сегодня: квартал, закрытый без подачи, не мешает выпустить счёт его датой", async t => {
  const s = await thirdQuarter(t);
  const preview = await s.call("periods.previewCloseQuarter", { year: 2026, quarter: 3 });
  await s.call("periods.closeQuarter", { year: 2026, quarter: 3, confirmation: preview.token });
  await s.issue("2026-09-30", [{ description: "Консультации", minor: "5000", vat: "domestic" }], {}, false);
  // 210,00 + 21 % of 50,00 (10,50): the closed quarter's 303 moved.
  assert.equal(await result(s), "22050");
});
