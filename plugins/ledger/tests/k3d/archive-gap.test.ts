// K3d, the inventory (review of moves 1–2, findings 1 and 4; spec §7.3, «Зазор»): a 303 in the AEAT archive whose
// provisional list was not written — its write after the archive's transaction failed. Today's answers, literally: the
// owner gets the step's raw error though the declaration is kept; F3 refuses by the archive; the period gate and
// placement count the quarter open; a later write does not finish the list (only the start's move does). K3d-6 changes
// these on purpose. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { stateSources } from "../../src/adapters/bb/periods/state-sources.ts";
import { levelStates } from "../../src/core/periods/state.ts";
import { settlementStand } from "../settlements/fixture.ts";

test("зазор: список 303 не записан после транзакции архива — сырая ошибка, декларация в архиве, F3 отказывает, «Периоды» и правило считают квартал открытым", async t => {
  const s = await settlementStand(t, [], "2026-10-05T10:00:00Z");
  const db = s.bb.storage.database() as unknown as ImportDatabase & { exec(sql: string): void };
  db.exec(`CREATE TABLE IF NOT EXISTS ledger_filed_periods (id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))) STRICT;
    CREATE TRIGGER k3d_gap BEFORE INSERT ON ledger_filed_periods BEGIN SELECT RAISE(ABORT, 'synthetic fault'); END`);
  await s.call("taxArchive.add", { kind: "period", id: "p3T", taxpayerId: "biz", year: 2026, code: "3T" });
  await s.call("taxArchive.add", { kind: "document", id: "f3T", periodId: "p3T", name: "303-3T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await assert.rejects(s.call("taxArchive.add", { kind: "declaration", id: "d3T", periodId: "p3T", model: "303", formVersion: "2026", documentId: "f3T",
    filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null }), { message: "synthetic fault" });
  // The declaration is kept: the archive's transaction committed before the step.
  assert.deepEqual(db.prepare("SELECT id FROM ledger_tax_archive WHERE kind='declaration'").all().map(row => row.id), ["d3T"]);
  db.exec("DROP TRIGGER k3d_gap");
  // F3 refuses by the archive alone (`issue-day.ts`, `archived`).
  await assert.rejects(s.issue("2026-09-10", [{ description: "Консультации", minor: "10000", vat: "domestic" }]),
    { message: "III квартал 2026 подан (303): счёт выпускается датой открытого периода — не раньше 01.10.2026." });
  // The period gate and placement: no provisional list — the quarter is open; a later write does not finish the list.
  await s.call("taxArchive.add", { kind: "document", id: "f3Tb", periodId: "p3T", name: "303-3T-b.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  const sources = stateSources(db);
  assert.deepEqual([levelStates(sources, 2026, 3).quarter, sources.filings.filter(row => row.model === "303").length], ["open", 0]);
});

test("зазор 130 (стоп K3d-3): строки поданной 130 не записаны после транзакции архива — IRPF считает квартал поданным по архиву, «Периоды» — открытым", async t => {
  const s = await settlementStand(t, [], "2026-07-10T10:00:00Z");
  const db = s.bb.storage.database() as unknown as ImportDatabase & { exec(sql: string): void };
  db.exec(`CREATE TABLE IF NOT EXISTS ledger_filed_periods (id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))) STRICT;
    CREATE TRIGGER k3d_gap130 BEFORE INSERT ON ledger_filed_periods BEGIN SELECT RAISE(ABORT, 'synthetic fault'); END`);
  await s.call("taxArchive.add", { kind: "period", id: "p2T", taxpayerId: "biz", year: 2026, code: "2T" });
  await s.call("taxArchive.add", { kind: "document", id: "f2T", periodId: "p2T", name: "130-2T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await assert.rejects(s.call("taxArchive.add", { kind: "declaration", id: "d2T", periodId: "p2T", model: "130", formVersion: "2026", documentId: "f2T",
    filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null }), { message: "synthetic fault" });
  db.exec("DROP TRIGGER k3d_gap130");
  // IRPF reads the archive: the closed date moves to the quarter's end; «Периоды» read the filed rows: none.
  assert.equal((await s.call("irpf.rules")).closedThrough, "2026-06-30");
  const sources = stateSources(db);
  assert.deepEqual([levelStates(sources, 2026, 2).quarter, sources.filings.filter(row => row.model === "130").length], ["open", 0]);
});
