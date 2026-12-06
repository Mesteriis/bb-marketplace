// Review 1, finding 2: quarters filed before this version are not shown as «цифры при подаче» of today's data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";
import { connect, restart } from "./restart.ts";
import { openFiledPeriods } from "../../src/adapters/bb/spain-tax/filed-periods.ts";

const invoice = (id: string, date: string, minor: string, base: string, vat: string) => ({ projectId: "_general", id, supplier: "SYNTHTOOLS SL",
  category: "other", date, minor, currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: base, rate: "21", vatMinor: vat } });

async function filedBefore(t: Parameters<typeof setup>[0], recordResult: boolean) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T10:00:00Z") });
  const host = await setup(t);
  const a = await connect(host.harness as never, host.bb);
  await a.call("registry.add", { kind: "business", id: "business", name: "Синтетическое дело" });
  await a.call("expenses.create", { clientId: null, expense: invoice("first", "2026-09-11", "12100", "10000", "2100") });
  await a.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "first", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-1" });
  const add = (input: object) => a.call("taxArchive.add", input);
  await add({ kind: "period", id: "per", taxpayerId: "tp", year: 2026, code: "3T" });
  await add({ kind: "document", id: "doc", periodId: "per", name: "303.pdf", contentType: "application/pdf", issuedOn: "2026-10-20",
    contentBase64: Buffer.from("%PDF-303").toString("base64") });
  await add({ kind: "declaration", id: "dec", periodId: "per", documentId: "doc", model: "303", formVersion: "2026", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  if (recordResult) await a.call("spainTax.recordFiled", { declarationId: "dec", resultMinor: "-2100", pendingMinor: "0" });
  // As on a16f58ec: nothing was fixed; then a late September invoice changed the quarter.
  a.db.exec("DELETE FROM ledger_filed_periods");
  await a.call("expenses.create", { clientId: null, expense: invoice("late", "2026-09-20", "24200", "20000", "4200") });
  await a.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "late", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-2" });
  t.mock.timers.setTime(new Date("2026-12-20T10:00:00Z").getTime());
  const b = await restart(a.harness as never);
  // A declaration in the archive without a recorded filing gets its provisional list at a start too (review 4 of the K1
  // audit): the quarter as the data gives it now, waiting for the owner's record.
  const open = await b.call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.equal(open.afterFiling.unconfirmed, true);
  assert.ok(open.issues.includes("303 за III квартал 2026: в архиве AEAT есть декларация, подача не записана — подтвердите состав в «Подаче декларации»."));
  // The owner's quarters were fixed at the update by b38d3f11 with the same view as a migration record: read as it is.
  const periods = openFiledPeriods(b.db as never);
  const value = periods.get("303", 2026, 3)!.value;
  b.db.exec("DELETE FROM ledger_filed_periods");
  periods.add({ model: "303", year: 2026, quarter: 3, at: "2026-12-20T10:00:00.000Z", reason: "migration", value });
  return b;
}

test("p5: 303 подан до обновления с результатом −21 €; поздний чек 200/42 — расхождение показано, «ничего не изменилось» не утверждается", async t => {
  const b = await filedBefore(t, true);
  const quarter = await b.call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.equal(quarter.afterFiling.basis, "migration");
  assert.equal(quarter.afterFiling.filedResultMinor, "-2100");
  assert.doesNotMatch(quarter.afterFiling.note, /ничего не изменилось/u);
  assert.match(quarter.afterFiling.note, /Подан до обновления Ledger: состав зафиксирован при обновлении 20\.12\.2026/u);
  assert.match(quarter.afterFiling.note, /Внесённый результат подачи −21,00 €, по зафиксированному составу −63,00 € — расхождение 42,00 €/u);
  assert.ok(quarter.issues.some((issue: string) => /расхождение 42,00 €/u.test(issue)));
});

test("303 подан до обновления без внесённого результата — «зафиксировано при обновлении, цифры подачи не внесены»", async t => {
  const b = await filedBefore(t, false);
  const quarter = await b.call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.equal(quarter.afterFiling.filedResultMinor, null);
  assert.match(quarter.afterFiling.note, /зафиксировано при обновлении 20\.12\.2026, цифры подачи не внесены/u);
  assert.doesNotMatch(quarter.afterFiling.note, /ничего не изменилось|Квартал подан 20\.12/u);
});

import { applyFiledDeductions } from "../../src/core/irpf/filed-period.ts";
test("130 подан до обновления: строки вычетов помечены «зафиксированы при обновлении», а не «при подаче»", () => {
  const view = { year: 2026, review: "needs_review", activityFrom: null, quarters: [1, 2, 3, 4].map(quarter => ({ quarter, expensesMinor: "0",
    depreciationMinor: "0", totalMinor: "0", count: 0 })), rows: [], depreciation: [], expensesMinor: "0", depreciationMinor: "0", totalMinor: "0",
    issues: [], assumptions: [] } as never;
  const result = applyFiledDeductions(view, [{ quarter: 3, rows: [], reason: "migration", at: "2026-12-20T10:00:00.000Z" }]);
  assert.ok(result.issues.some(issue => /130 за III квартал подан до обновления Ledger: строки вычетов зафиксированы при обновлении 20\.12\.2026 по данным на ту дату/u.test(issue)));
});

// Review 2, finding 7: after a fixation «до обновления» Ledger cannot know whether a row added later was in the filed form.
test("303 подан до обновления: строка, добавленная после фиксации, — «вошло ли в декларацию, неизвестно», а не «не вошло»", async t => {
  const b = await filedBefore(t, true);
  await b.call("expenses.create", { clientId: null, expense: invoice("after", "2026-09-25", "12100", "10000", "2100") });
  await b.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "after", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-3" });
  const quarter = await b.call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.equal(quarter.afterFiling.rows.length, 1);
  assert.doesNotMatch(quarter.afterFiling.note, /не вошло в декларацию/u);
  // Not in the fixed view: counted once, in the open IV (review 3 of the K1 audit); whether the filed form held it is not known.
  assert.match(quarter.afterFiling.note, /После фиксации при обновлении появилось — 1, база 100,00 €, IVA 21,00 €: вошло ли это в поданную декларацию, Ledger не знает — учтено в периоде исправления, сверьте с поданной формой\./u);
  const fourth = await b.call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(["28", "29"].map(box => fourth.boxes.find((row: any) => row.box === box)?.minor), ["10000", "2100"]);
});

test("130 подан до обновления: изменение после фиксации — «вошло ли в декларацию, неизвестно» и строка помечена", () => {
  const row = { id: "late", quarter: 3, date: "2026-09-20", title: "SYNTHTOOLS SL", irpfMinor: "20000", assetId: null } as never;
  const view = { year: 2026, review: "needs_review", activityFrom: null, quarters: [1, 2, 3, 4].map(quarter => ({ quarter, expensesMinor: "0",
    depreciationMinor: "0", totalMinor: "0", count: 0 })), rows: [row], depreciation: [], expensesMinor: "20000", depreciationMinor: "0", totalMinor: "20000",
    issues: [], assumptions: [] } as never;
  const result = applyFiledDeductions(view, [{ quarter: 3, rows: [], reason: "migration", at: "2026-12-20T10:00:00.000Z" }]);
  assert.deepEqual(result.afterFiling?.map(item => [item.id, item.differenceMinor, item.unknown]), [["late", "20000", true]]);
  assert.ok(result.issues.includes("После фиксации 130 при обновлении изменилось — 1, разница +200,00 €: вошло ли это в поданную декларацию, Ledger не знает — сверьте с поданной формой."));
  assert.equal(result.issues.some(issue => issue.includes("не вошло в декларацию")), false);
});
