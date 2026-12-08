// K3b (в), discrepancy 9: a filed 130 freezes the whole IRPF of its quarter — the income too, as the target counts it at
// the filing (a snapshot, not a rebuild by timestamps). The filed quarter's reference estimate counts from the snapshot: a
// late income no longer moves it (1 216 / 1 216); «После подачи» gets a line «доход» with the difference both ways
// (+100,00). The filed sum and the open quarter's cumulative 130 do not change (IV 134,00 as before). A filing before K3b
// gets its snapshot at the move — as Ledger counts the income that day, marked. Stand of the spec (small slice 7): invoice
// 6 400,00 paid 10.08, invoice 1 000,00 paid 10.10, 130 III filed and paid 1 216,00 on 15.10. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import plugin from "../../server.ts";
import { afterFilingText } from "../../src/ui/cashflow/model.ts";
import { settlementStand } from "../settlements/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;

async function lateIncomeStand(t: Parameters<typeof settlementStand>[0]) {
  const s = await settlementStand(t, [{ id: "r1", date: "2026-08-10", amount: "7744.00" }, { id: "r2", date: "2026-10-10", amount: "1210.00" },
    { id: "r3", date: "2026-09-25", amount: "121.00" }], "2026-08-05T10:00:00Z");
  const third = await s.issue("2026-08-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await s.pay("r1", [{ invoiceId: third.id, minor: "774400" }]);
  await s.travel("2026-09-02");
  const late = await s.issue("2026-09-01", [{ description: "Консультации", minor: "10000", vat: "domestic" }]);
  await s.travel("2026-10-15");
  const fourth = await s.issue("2026-10-05", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  await s.pay("r2", [{ invoiceId: fourth.id, minor: "121000" }]);
  for (const record of [
    { kind: "period", id: "p3", taxpayerId: "biz", year: 2026, code: "3T" },
    { kind: "document", id: "f3", periodId: "p3", name: "130-3T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: "2026-10-15" },
    { kind: "declaration", id: "d3", periodId: "p3", model: "130", formVersion: "2026", documentId: "f3", filingYear: 2026, filingDueOn: null,
      directDebitDueOn: null, deadlineSource: null },
    { kind: "payment", id: "pay3", periodId: "p3", declarationId: "d3", documentId: "f3", paidOn: "2026-10-15", minor: "121600", reference: "Recibo" },
  ]) await s.call("taxArchive.add", record);
  return { s, late };
}
const quarters = async (s: Stand) => (await s.call("cashflow.view")).taxTarget.quarters
  .filter((row: { quarter: number }) => row.quarter >= 3).map((row: any) => [row.quarter, row.filedMinor, row.estimateMinor]);
const filed130 = (s: Stand) => JSON.parse(String((s.bb.storage.database() as any).prepare("SELECT body FROM ledger_filed_periods WHERE id='130:2026:3'").get().body));

test("подача 130 III фиксирует доход квартала снимком: 6 400,00 (оплата 10.08) с документом", async t => {
  const { s } = await lateIncomeStand(t);
  const row = filed130(s);
  assert.deepEqual([row.incomeReason, row.income.map((item: any) => [item.date, item.minor])], ["declaration", [["2026-08-10", "640000"]]]);
  assert.ok(row.income[0].id.length > 0 && row.income[0].description.length > 0);
});

test("доход III, привязанный после подачи: оценка III — 1 216 / 1 216 (было 1 235); IV — 134,00 как прежде; «После подачи: доход +100,00»", async t => {
  const { s, late } = await lateIncomeStand(t);
  assert.deepEqual(await quarters(s), [[3, "121600", "121600"], [4, null, "11600"]]);
  await s.pay("r3", [{ invoiceId: late.id, minor: "12100" }]);
  // Was [3, "121600", "123500"]: the estimate of the filed III moved with the late income. The open IV counts it, as before.
  assert.deepEqual(await quarters(s), [[3, "121600", "121600"], [4, null, "13400"]]);
  const target = (await s.call("cashflow.view")).taxTarget;
  assert.deepEqual(target.afterFiling, [{ quarter: 3, minor: "10000", kind: "income" }]);
  assert.deepEqual(afterFilingText(target), ["После подачи 130 за III квартал: доход +100,00 €"]);
  // «Периоды» says it beside the filed quarter.
  const q3 = (await s.call("periods.view")).years.find((row: any) => row.year === 2026).quarters.find((row: any) => row.quarter === 3);
  assert.deepEqual(q3.changed.map((row: any) => row.text).filter((text: string) => text.includes("доход")), ["После подачи 130 за III квартал 2026: доход +100,00 €"]);
  // The sum of the filing and the snapshot stay.
  assert.deepEqual(filed130(s).income.map((item: any) => item.minor), ["640000"]);
});

test("без позднего дохода строки «доход» нет; оценки прежние", async t => {
  const { s } = await lateIncomeStand(t);
  const target = (await s.call("cashflow.view")).taxTarget;
  assert.deepEqual([target.afterFiling ?? null, afterFilingText(target)], [null, []]);
});

test("подача до K3b: снимок дохода — при переносе, как Ledger считает доход в день переноса, с пометкой «сверьте с поданной формой»", async t => {
  const { s, late } = await lateIncomeStand(t);
  await s.pay("r3", [{ invoiceId: late.id, minor: "12100" }]);
  // The 130 of III as a version before K3b left it: the deduction rows, no income.
  const db = s.bb.storage.database() as any;
  const { income: _income, incomeReason: _reason, incomeAt: _at, ...before } = filed130(s);
  db.prepare("UPDATE ledger_filed_periods SET body=? WHERE id='130:2026:3'").run(JSON.stringify(before));
  const started = await s.harness.lifecycle.reload(next => plugin(next));
  t.after(() => started.harness.lifecycle.dispose());
  await new Promise(resolve => setTimeout(resolve, 300));
  const row = JSON.parse(String((started.bb.storage.database() as any).prepare("SELECT body FROM ledger_filed_periods WHERE id='130:2026:3'").get().body));
  assert.deepEqual([row.incomeReason, row.income.map((item: any) => [item.date, item.minor])], ["migration", [["2026-08-10", "640000"], ["2026-09-25", "10000"]]]);
  const token = (await (await started.harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${"A".repeat(43)}`, "content-type": "application/json" }, body: "{}" })).json() as { token: string }).token;
  const target = (await started.harness.behavior.callRpc("cashflow.view", { token }) as any).taxTarget;
  // Taken as counted at the move: 1 235,00 (20 % × 95 % × 6 500,00), no «доход» after it; the mark says so.
  assert.deepEqual(target.quarters.filter((item: any) => item.quarter >= 3).map((item: any) => [item.quarter, item.filedMinor, item.estimateMinor]),
    [[3, "121600", "123500"], [4, null, "13400"]]);
  assert.equal(target.afterFiling ?? null, null);
  assert.ok(target.notes.includes("Доход 130 за III квартал зафиксирован при обновлении Ledger 15.10.2026 по данным на ту дату, а не на дату подачи — сверьте с поданной формой."),
    target.notes.join("\n"));
});

// Review 1, item 7: `irpf.annual` takes the filed quarter's estimate from the snapshot (1 235,00 → 1 216,00) — a field that
// may differ from 5d1ee926; the model 100 totals stay as they were (the year counts all the year's income, the late one too).
test("irpf.annual: оценка поданного III — из снимка 1 216,00 (было 1 235,00); итоги модели 100 не меняются", async t => {
  const { s, late } = await lateIncomeStand(t);
  await s.pay("r3", [{ invoiceId: late.id, minor: "12100" }]);
  const annual = await s.call("irpf.annual", { year: 2026 });
  assert.deepEqual(annual.advances.filter((row: any) => row.quarter >= 3).map((row: any) => [row.quarter, row.filedMinor, row.estimateMinor]),
    [[3, "121600", "121600"], [4, null, "13400"]]);
  const totals = [annual.incomeMinor, annual.advancesMinor, annual.resultMinor];
  // Without the snapshot (a filing before K3b, income fixed at the move with the late one) the same totals.
  const db = s.bb.storage.database() as any;
  const { income: _income, incomeReason: _reason, incomeAt: _at, ...before } = filed130(s);
  db.prepare("UPDATE ledger_filed_periods SET body=? WHERE id='130:2026:3'").run(JSON.stringify(before));
  const started = await s.harness.lifecycle.reload(next => plugin(next));
  t.after(() => started.harness.lifecycle.dispose());
  await new Promise(resolve => setTimeout(resolve, 300));
  const token = (await (await started.harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${"A".repeat(43)}`, "content-type": "application/json" }, body: "{}" })).json() as { token: string }).token;
  const moved = await started.harness.behavior.callRpc("irpf.annual", { token, year: 2026 }) as any;
  assert.equal(moved.advances.find((row: any) => row.quarter === 3).estimateMinor, "123500");
  assert.deepEqual([moved.incomeMinor, moved.advancesMinor, moved.resultMinor], totals);
  // Income 6 400 + 100 + 1 000 = 7 500,00; advances filed: 1 216,00.
  assert.deepEqual(totals.slice(0, 2), ["750000", "121600"]);
});

// Review 1, item 8: the move leaves the filings of a closed year untouched, as the reading does (`!frozenOf`).
test("перенос не трогает подачи закрытого года: записи 130 без снимка дохода байт в байт те же", async t => {
  const { s } = await lateIncomeStand(t);
  const db = s.bb.storage.database() as any;
  const { income: _income, incomeReason: _reason, incomeAt: _at, ...before } = filed130(s);
  db.prepare("UPDATE ledger_filed_periods SET body=? WHERE id='130:2026:3'").run(JSON.stringify(before));
  await s.call("irpf.saveSettings", { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review", closed: true });
  const rows = () => (db.prepare("SELECT id, body, at FROM ledger_filed_periods ORDER BY id").all() as any[]).map(row => ({ ...row }));
  const was = rows();
  assert.equal(JSON.parse(was.find(row => row.id === "130:2026:3").body).income, undefined);
  const started = await s.harness.lifecycle.reload(next => plugin(next));
  t.after(() => started.harness.lifecycle.dispose());
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.deepEqual((started.bb.storage.database() as any).prepare("SELECT id, body, at FROM ledger_filed_periods ORDER BY id").all().map((row: any) => ({ ...row })), was);
});

// Review 2 of (a)/(b), item 3: the filed quarter's estimate from the snapshot reaches every reader of it — the carry-over of
// the unpaid, «просрочено», the «Налоги» envelope. The 130 of IV is in the AEAT archive with no payment (so not deducted),
// a late IV income is paid after it. IV 2026 counts 10 % of difficult expenses (simplified method): the snapshot 20 % × 90 %
// × 6 400,00 = 1 152,00; today's income would give 20 % × 90 % × 6 500,00 = 1 170,00. Item 4: the note names the quarter as
// in the archive without its filed sum, not «Ещё не подан»; the numbers stay.
async function fourthStand(t: Parameters<typeof settlementStand>[0]) {
  const s = await settlementStand(t, [{ id: "r1", date: "2026-11-10", amount: "7744.00" }, { id: "r3", date: "2026-12-20", amount: "121.00" }], "2026-11-05T10:00:00Z");
  const fourth = await s.issue("2026-11-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await s.pay("r1", [{ invoiceId: fourth.id, minor: "774400" }]);
  await s.travel("2026-12-01");
  const late = await s.issue("2026-12-01", [{ description: "Консультации", minor: "10000", vat: "domestic" }]);
  await s.travel("2027-01-15");
  for (const record of [
    { kind: "period", id: "p4", taxpayerId: "biz", year: 2026, code: "4T" },
    { kind: "document", id: "f4", periodId: "p4", name: "130-4T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: "2027-01-15" },
    { kind: "declaration", id: "d4", periodId: "p4", model: "130", formVersion: "2026", documentId: "f4", filingYear: 2026, filingDueOn: null,
      directDebitDueOn: null, deadlineSource: null },
  ]) await s.call("taxArchive.add", record);
  await s.pay("r3", [{ invoiceId: late.id, minor: "12100" }]);
  await s.travel("2027-02-15");
  return s;
}
const cascade = async (s: Stand) => {
  const view = await s.call("cashflow.view");
  const taxes = view.spain.envelopes.find((row: any) => row.id === "taxes");
  return [view.taxTarget.carryover.map((row: any) => [row.year, row.quarter, row.unpaidMinor]), view.setAside.overdueMinor,
    taxes.lines.find((line: any) => line.label.startsWith("Не внесено: IV квартал 2026")).minor];
};

test("поздний доход после подачи 130 IV: перенос неуплаченного, «просрочено» и конверт — 1 152,00 из снимка (живой доход дал бы 1 170,00)", async t => {
  const s = await fourthStand(t);
  assert.deepEqual(await cascade(s), [[[2026, 4, "115200"]], "115200", "115200"]);
  // Without the snapshot the same readers follow today's income.
  (s.bb.storage.database() as any).prepare("DELETE FROM ledger_filed_periods WHERE id='130:2026:4'").run();
  assert.deepEqual(await cascade(s), [[[2026, 4, "117000"]], "117000", "117000"]);
});

test("заметка аванса квартала с декларацией 130 в архиве без суммы — «в архиве AEAT, сумма подачи не внесена», не «Ещё не подан»; числа прежние", async t => {
  const s = await fourthStand(t);
  const annual = await s.call("irpf.annual", { year: 2026 });
  assert.deepEqual(annual.advances.map((row: any) => [row.quarter, row.filedMinor, row.estimateMinor, row.note]), [
    [1, null, "0", "Ещё не подан."], [2, null, "0", "Ещё не подан."], [3, null, "0", "Ещё не подан."],
    [4, null, "115200", "Декларация 130 в архиве AEAT, сумма подачи не внесена: оценка 1 152,00 € — не вычтена; внесите платёж или результат подачи."],
  ]);
  assert.ok(annual.notes.includes("130 за IV квартал в архиве AEAT без суммы подачи: аванс не вычтен."), annual.notes.join("\n"));
  assert.ok(!annual.notes.some((note: string) => note.startsWith("Не поданы 130")), annual.notes.join("\n"));
});
