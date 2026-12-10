// K3d-6b, decision 2 (the coordinator, 10.12.2026): a second declaration of the same model and period (complementaria,
// sustitutiva) — a journal entry «декларация-замена» and a finding «сверьте состав с заменой»; the first one's composition
// stays, the finding never closes by itself. The sum (AEAT, instructions of model 130: «casilla 18 — en el supuesto de
// autoliquidación complementaria … el resultado a ingresar de las autoliquidaciones … presentadas anteriormente por el
// mismo ejercicio y período»; «casilla 19 — 17 − 18»): the complementaria's result is what it adds, so the quarter's filed
// sum is 60 + 20 = 80 € (its casilla 17), never the two whole ones. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "../settlements/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
async function declare(s: Stand, id: string, model: string, period: string, resultMinor?: string) {
  await s.call("taxArchive.add", { kind: "document", id: `f-${id}`, periodId: period, name: `${model}-${id}.pdf`, contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await s.call("taxArchive.add", { kind: "declaration", id, periodId: period, model, formVersion: "2026", documentId: `f-${id}`, filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  if (resultMinor === undefined) return;
  await s.call("spainTax.recordFiled", { declarationId: id, resultMinor, pendingMinor: "0" });
  await s.call("taxArchive.add", { kind: "payment", id: `pay-${id}`, periodId: period, declarationId: id, documentId: `f-${id}`, paidOn: "2026-07-15",
    minor: resultMinor, reference: "Synthetic receipt" });
}
const db = (s: Stand) => s.bb.storage.database() as unknown as ImportDatabase;
const filedRow = (s: Stand, id: string) => db(s).prepare("SELECT body, at FROM ledger_filed_periods WHERE id=?").get(id);
const journal = (s: Stand) => db(s).prepare("SELECT detail FROM ledger_spain_tax_journal WHERE action='taxArchive.replacement' ORDER BY sequence").all()
  .map(row => JSON.parse(String(row.detail)));

test("130 II и её complementaria: состав первой не меняется, сумма квартала 80 € (60 + 20) в платежах и в оценке 100, запись журнала и находка", async t => {
  const s = await settlementStand(t, [], "2026-07-10T10:00:00Z");
  await s.call("taxArchive.add", { kind: "period", id: "p2T", taxpayerId: "biz", year: 2026, code: "2T" });
  await declare(s, "d1", "130", "p2T", "6000");
  const before = filedRow(s, "130:2026:2");
  await s.travel("2026-07-20");
  await declare(s, "d2", "130", "p2T", "2000");
  assert.deepEqual(filedRow(s, "130:2026:2"), before);
  const second = (await s.call("cashflow.view")).taxTarget.quarters[1];
  assert.deepEqual([second.filedMinor, second.paidMinor, second.state], ["8000", "8000", "paid"]);
  const advances = (await s.call("irpf.annual", { year: 2026 })).advances;
  assert.equal(advances.find((row: { quarter: number }) => row.quarter === 2).filedMinor, "8000");
  assert.deepEqual(journal(s), [{ declarationId: "d2", replaces: "d1", model: "130", year: 2026, code: "2T" }]);
  const text = "Декларация-замена Modelo 130 за 2T 2026 загружена 20.07.2026: состав квартала зафиксирован по первой декларации и не меняется — "
    + "сверьте состав с заменой. Результат замены — то, что она добавляет (casilla 19 = 17 − 18).";
  assert.deepEqual((await s.call("periods.check")).findings.filter((row: { text: string }) => row.text.startsWith("Декларация-замена")), [{ period: "II квартал 2026", text }]);
  // The finding does not close by itself: a later read still has it.
  await s.travel("2026-08-01");
  assert.equal((await s.call("periods.check")).findings.filter((row: { text: string }) => row.text === text).length, 1);
});

test("303 III и замена: предварительный список первой не переписывается", async t => {
  const s = await settlementStand(t, [], "2026-10-05T10:00:00Z");
  await s.issue("2026-09-10", [{ description: "Работы", minor: "100000", vat: "domestic" }]);
  await s.call("taxArchive.add", { kind: "period", id: "p3T", taxpayerId: "biz", year: 2026, code: "3T" });
  await declare(s, "v1", "303", "p3T");
  const before = filedRow(s, "303:2026:3");
  assert.ok(before);
  await s.issue("2026-10-05", [{ description: "Работы IV", minor: "50000", vat: "domestic" }]);
  await s.travel("2026-10-10");
  await declare(s, "v2", "303", "p3T");
  assert.deepEqual(filedRow(s, "303:2026:3"), before);
  assert.deepEqual(journal(s), [{ declarationId: "v2", replaces: "v1", model: "303", year: 2026, code: "3T" }]);
});
