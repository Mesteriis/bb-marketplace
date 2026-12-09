// K3d-6a (spec §7.3): a declaration enters the AEAT archive in one transaction with what it holds — the provisional list of
// 303/349, the filed 130's rows, the write-offs it freezes. When any of them is not written, the declaration is not in the
// archive either: the owner reads which step failed and that nothing is written; the quarter stays as it was. Before K3d-6a
// the declaration stayed and the rest did not (the gap: F3 refused by the archive while «Периоды» counted the quarter open).
// Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { stateSources } from "../../src/adapters/bb/periods/state-sources.ts";
import { levelStates } from "../../src/core/periods/state.ts";
import { settlementStand } from "../settlements/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
type Db = ImportDatabase & { exec(sql: string): void };
const fault = (db: Db) => db.exec(`CREATE TABLE IF NOT EXISTS ledger_filed_periods (id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))) STRICT;
  CREATE TRIGGER k3d_gap BEFORE INSERT ON ledger_filed_periods BEGIN SELECT RAISE(ABORT, 'synthetic fault'); END`);
async function period(s: Stand, code: string, model: string) {
  await s.call("taxArchive.add", { kind: "period", id: `p${code}`, taxpayerId: "biz", year: 2026, code });
  await s.call("taxArchive.add", { kind: "document", id: `f${code}`, periodId: `p${code}`, name: `${model}-${code}.pdf`, contentType: "application/pdf",
    contentBase64: "YWJj", issuedOn: null });
}
const declare = (s: Stand, code: string, model: string) => s.call("taxArchive.add", { kind: "declaration", id: `d${code}`, periodId: `p${code}`, model,
  formVersion: "2026", documentId: `f${code}`, filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
const declarations = (db: Db) => db.prepare("SELECT id FROM ledger_tax_archive WHERE kind='declaration'").all().map(row => row.id);

test("K3d-6a: список 303 не записался — декларации в архиве нет, владелец видит шаг; квартал открыт для всех; повтор загрузки закрывает его для всех", async t => {
  const s = await settlementStand(t, [], "2026-10-05T10:00:00Z");
  const db = s.bb.storage.database() as unknown as Db;
  await period(s, "3T", "303");
  fault(db);
  await assert.rejects(declare(s, "3T", "303"),
    { message: "Декларация 303 не сохранена в архив: шаг «предварительный список 303» не выполнен, ничего не записано. Загрузите её снова; если отказ повторится, причина записана в журнал Ledger." });
  assert.deepEqual(declarations(db), []);
  // F3 and the period gate agree: the quarter is open.
  assert.equal((await s.issue("2026-09-10", [{ description: "Консультации", minor: "10000", vat: "domestic" }])).state, "issued");
  assert.deepEqual([levelStates(stateSources(db), 2026, 3).quarter, stateSources(db).filings.length], ["open", 0]);
  db.exec("DROP TRIGGER k3d_gap");
  await declare(s, "3T", "303");
  assert.deepEqual([declarations(db), levelStates(stateSources(db), 2026, 3).quarter, stateSources(db).filings.filter(row => row.model === "303").length],
    [["d3T"], "filed", 1]);
  await assert.rejects(s.issue("2026-09-12", [{ description: "Консультации", minor: "10000", vat: "domestic" }]),
    { message: "III квартал 2026 подан (303): счёт выпускается датой открытого периода — не раньше 01.10.2026." });
});

test("K3d-6a: строки поданной 130 не записались — декларации нет, закрытая дата IRPF и «Периоды» не двигаются; повтор — двигаются вместе", async t => {
  const s = await settlementStand(t, [], "2026-07-10T10:00:00Z");
  const db = s.bb.storage.database() as unknown as Db;
  await period(s, "2T", "130");
  fault(db);
  await assert.rejects(declare(s, "2T", "130"),
    { message: "Декларация 130 не сохранена в архив: шаг «строки поданной 130» не выполнен, ничего не записано. Загрузите её снова; если отказ повторится, причина записана в журнал Ledger." });
  assert.deepEqual([declarations(db), (await s.call("irpf.rules")).closedThrough, levelStates(stateSources(db), 2026, 2).quarter], [[], null, "open"]);
  db.exec("DROP TRIGGER k3d_gap");
  await declare(s, "2T", "130");
  assert.deepEqual([declarations(db), (await s.call("irpf.rules")).closedThrough, levelStates(stateSources(db), 2026, 2).quarter,
    stateSources(db).filings.filter(row => row.model === "130").length], [["d2T"], "2026-06-30", "filed", 1]);
});

test("K3d-6a, проверка 1: журнал периода не записался — декларации нет, владелец видит шаг «журнал периода»", async t => {
  const s = await settlementStand(t, [], "2026-07-10T10:00:00Z");
  const db = s.bb.storage.database() as unknown as Db;
  await period(s, "2T", "130");
  db.exec("CREATE TRIGGER k3d_journal BEFORE INSERT ON ledger_period_journal BEGIN SELECT RAISE(ABORT, 'synthetic fault'); END");
  await assert.rejects(declare(s, "2T", "130"),
    { message: "Декларация 130 не сохранена в архив: шаг «журнал периода» не выполнен, ничего не записано. Загрузите её снова; если отказ повторится, причина записана в журнал Ledger." });
  assert.deepEqual(declarations(db), []);
});

test("K3d-6a, проверка 2: вид года для 100 не досчитан после транзакции — владелец читает, что декларация сохранена и год закрыт", async t => {
  const s = await settlementStand(t, [], "2026-07-10T10:00:00Z");
  const db = s.bb.storage.database() as unknown as Db;
  await s.call("taxArchive.add", { kind: "period", id: "pY", taxpayerId: "biz", year: 2025, code: "0A" });
  await s.call("taxArchive.add", { kind: "document", id: "fY", periodId: "pY", name: "100-2025.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  db.exec(`CREATE TABLE IF NOT EXISTS ledger_irpf_closed_years (year INTEGER PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL) STRICT;
    CREATE TRIGGER k3d_view BEFORE UPDATE ON ledger_irpf_closed_years BEGIN SELECT RAISE(ABORT, 'synthetic fault'); END`);
  await assert.rejects(s.call("taxArchive.add", { kind: "declaration", id: "dY", periodId: "pY", model: "100", formVersion: "2025", documentId: "fY", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null }),
    { code: "conflict", message: "Декларация 100 сохранена, 2025 год закрыт; расчёт года не досчитан — он будет досчитан при открытии годового расчёта IRPF. Причина записана в журнал Ledger." });
  assert.deepEqual([declarations(db), db.prepare("SELECT count(*) AS n FROM ledger_irpf_closed_years").get()!.n], [["dY"], 1]);
});

test("K3d-6a, проверка K3d-3 (N05): перенос журнала упал до записи декларации — владелец видит шаг «журнал периода», декларации нет", async t => {
  const s = await settlementStand(t, [], "2026-07-10T10:00:00Z");
  const db = s.bb.storage.database() as unknown as Db;
  await period(s, "1T", "303");
  await declare(s, "1T", "303");
  // The journal lost its entries (a profile of an earlier build): the next declaration moves them first — and that fails.
  db.exec("DELETE FROM ledger_period_journal");
  db.exec("CREATE TRIGGER k3d_move BEFORE INSERT ON ledger_period_journal BEGIN SELECT RAISE(ABORT, 'synthetic fault'); END");
  await period(s, "2T", "130");
  await assert.rejects(declare(s, "2T", "130"),
    { message: "Декларация 130 не сохранена в архив: шаг «журнал периода» не выполнен, ничего не записано. Загрузите её снова; если отказ повторится, причина записана в журнал Ledger." });
  assert.deepEqual(declarations(db), ["d1T"]);
});
