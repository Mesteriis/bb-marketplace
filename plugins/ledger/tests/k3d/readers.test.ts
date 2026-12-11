// K3d, the inventory's guard (spec §7): today's answers of each reader of the closing at the borders — a quarter closed
// without filing, filed (recorded, or only in the AEAT archive), a year closed and reopened. K3d moves the readers to one
// source without changing these answers: each slice keeps them literally. Synthetic data; texts from the readers' own words.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { recordFiling } from "../settlements/filing.ts";
import { settlementStand } from "../settlements/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
const archive = async (s: Stand, code: string, models: readonly string[]) => {
  await s.call("taxArchive.add", { kind: "period", id: `p${code}`, taxpayerId: "biz", year: 2026, code });
  for (const model of models) {
    await s.call("taxArchive.add", { kind: "document", id: `f${code}${model}`, periodId: `p${code}`, name: `${model}-${code}.pdf`, contentType: "application/pdf",
      contentBase64: "YWJj", issuedOn: null });
    await s.call("taxArchive.add", { kind: "declaration", id: `d${code}${model}`, periodId: `p${code}`, model, formVersion: "2026", documentId: `f${code}${model}`,
      filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  }
};
/**
 * 2026: I — 303 recorded by the owner, no declaration in the archive; II — 303 and 130 in the archive only (a provisional
 * list); III — closed without filing; IV — open. Invoices of 05.02 and 05.08.
 */
async function world(t: Parameters<typeof settlementStand>[0]) {
  const s = await settlementStand(t, [], "2026-02-05T10:00:00Z");
  const first = await s.issue("2026-02-05", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  await s.travel("2026-04-10");
  await recordFiling(s.call, "303", 2026, 1, "2026-04-10");
  await s.travel("2026-07-10");
  await archive(s, "2T", ["303", "130"]);
  await s.travel("2026-08-05");
  const third = await s.issue("2026-08-05", [{ description: "Консультации", minor: "50000", vat: "domestic" }], {}, false);
  await s.travel("2026-10-05");
  const preview = await s.call("periods.previewCloseQuarter", { year: 2026, quarter: 3 });
  await s.call("periods.closeQuarter", { year: 2026, quarter: 3, confirmation: preview.token });
  return { s, first, third };
}
const issue = (s: Stand, day: string) => s.issue(day, [{ description: "Консультации", minor: "10000", vat: "domestic" }], {}, false);

test("F3, выпуск счёта (`issue-day.ts:18`): подан записью или архивом — отказ; закрыт без подачи — выпускается", async t => {
  const { s } = await world(t);
  // Tails of K3, move 2: the first open day after the filed I and II (was 01.04 — a day of the filed II).
  await assert.rejects(issue(s, "2026-02-10"), { message: "I квартал 2026 подан (303): счёт выпускается датой открытого периода — не раньше 01.07.2026." });
  await assert.rejects(issue(s, "2026-05-10"), { message: "II квартал 2026 подан (303): счёт выпускается датой открытого периода — не раньше 01.07.2026." });
  assert.equal((await issue(s, "2026-09-10")).state, "issued");
});

test("аннулирование (`invoices/store.ts:222`): по архиву 303/349 — счёт квартала, закрытого без подачи, аннулируется сегодня", async t => {
  const { s, third } = await world(t);
  const input = { id: third.id.slice("manual:".length), on: "2026-10-05", reason: "Ошибка" };
  const done = await s.call("invoices.void", { requestId: randomUUID(), ...input, confirmation: (await s.call("invoices.previewVoid", input)).token });
  assert.equal(done.invoice?.state ?? done.state, "void");
});

test("закрытая дата IRPF (`irpf/service.ts:91`): по архиву 130 — 30.06.2026; квартал, закрытый без подачи, её не двигает; средство до неё — отказ F11, после — сохраняется", async t => {
  const { s } = await world(t);
  assert.deepEqual([(await s.call("irpf.rules")).closedThrough, (await s.call("irpf.rules")).firstOpenDay], ["2026-06-30", "2026-07-01"]);
  await assert.rejects(s.call("irpf.saveAsset", { id: null, title: "Монитор (синтетика)", group: "information", inServiceOn: "2026-05-20", isNew: true, source: null, costMinor: "25000" }),
    { message: "Период по 30.06.2026 закрыт (поданы декларации или год закрыт): средство с датой 20.05.2026 не добавить и не изменить — вычеты закрытого периода не меняются." });
  assert.equal((await s.call("irpf.saveAsset", { id: null, title: "Монитор (синтетика)", group: "information", inServiceOn: "2026-08-20", isNew: true, source: null,
    costMinor: "25000" })).asset.inServiceOn, "2026-08-20");
});

test("303 квартала, закрытого без подачи (`spain-tax/service.ts:339`): считается живым составом — поздняя покупка меняет результат", async t => {
  const { s } = await world(t);
  const result = async () => (await s.call("spainTax.quarter", { year: 2026, quarter: 3 })).resultMinor;
  assert.equal(await result(), "10500");
  await s.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "late", supplier: "SYNTHTOOLS SL", category: "other", date: "2026-09-10",
    minor: "24200", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "late", regime: "es_vat", supplierName: "Synthtools SL", country: "ES", vatNumber: null, reference: "ST-1" });
  assert.equal(await result(), "6300");
});

test("страж (расхождение 4): подача записана без декларации в архиве — находка; владелец добавил декларацию — находки нет", async t => {
  const { s } = await world(t);
  assert.deepEqual((await s.call("periods.check")).findings, [{ period: "I квартал 2026",
    text: "Подача 303 за I квартал 2026 записана, а декларации в архиве AEAT нет: дата закрытия (выпуск исправлений, правила) её не видит." }]);
  await archive(s, "1T", ["303"]);
  assert.deepEqual(await s.call("periods.check"), { ok: true, findings: [] });
});

test("закрытый год (`irpf/service.ts:402,469`): решения года не меняются; переоткрыт — меняются", async t => {
  const s = await settlementStand(t, [], "2027-01-20T10:00:00Z");
  const settings = { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review" };
  await s.call("irpf.saveSettings", { ...settings, closed: true });
  await assert.rejects(s.call("irpf.saveSettings", { ...settings, withholdingMinor: "1000", closed: true }),
    { message: "2026 год закрыт: решения года (подача, удержания, ставка, Россия) не меняется. Исправить — «Открыть год заново» в «IRPF» → «Решения года»." });
  const preview = await s.call("irpf.previewReopen", { year: 2026 });
  await s.call("irpf.reopenYear", { year: 2026, confirmation: preview.token });
  const saved = await s.call("irpf.saveSettings", { ...settings, withholdingMinor: "1000", closed: false });
  assert.deepEqual([saved.changed, saved.settings.withholdingMinor, saved.settings.closed], [true, "1000", false]);
});

test("правило K3c (сухой режим): «подано» — объединение: квартал с подачей только записью и квартал с декларацией только в архиве", async t => {
  const { dryLines } = await import("../../src/adapters/bb/periods/dry.ts");
  const { s } = await world(t);
  for (const [id, date] of [["q1", "2026-02-20"], ["q2", "2026-05-20"]]) {
    await s.call("expenses.create", { clientId: null, expense: { projectId: "_general", id, supplier: "SYNTHTOOLS SL", category: "other", date, minor: "24200",
      currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  }
  assert.deepEqual(dryLines(s.bb.storage.database() as any).map(row => row.text), [
    "I квартал 2026 подан (303): расход датой 20.02.2026 записывается поздней записью в открытом периоде (с 01.10.2026) с отметкой своего квартала.",
    "II квартал 2026 подан (130 и 303): расход датой 20.05.2026 записывается поздней записью в открытом периоде (с 01.10.2026) с отметкой своего квартала.",
  ]);
});

test("аннулирование при объединении «подано»: подачу не записать до конца квартала — аннулирование сегодняшней датой после записанной подачи не меняется", async t => {
  const s = await settlementStand(t, [], "2026-03-05T10:00:00Z");
  const invoice = await s.issue("2026-03-05", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  await s.travel("2026-03-20");
  await assert.rejects(recordFiling(s.call, "303", 2026, 1, "2026-03-20"), { message: "Дата подачи — после конца квартала." });
  await s.travel("2026-04-10");
  await recordFiling(s.call, "303", 2026, 1, "2026-04-10");
  const input = { id: invoice.id.slice("manual:".length), on: "2026-04-10", reason: "Ошибка" };
  const done = await s.call("invoices.void", { requestId: randomUUID(), ...input, confirmation: (await s.call("invoices.previewVoid", input)).token });
  assert.equal(done.invoice?.state ?? done.state, "void");
});
