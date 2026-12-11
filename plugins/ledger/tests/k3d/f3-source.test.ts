// K3d-7: F3 (the issue's day), the operation's day and the void's day read «подано» as «Периоды» do (stateSources().filings,
// levelStates) — one «подано»; a 303/349 in the AEAT archive without its list (a failed move, an earlier layout) is no
// «filed» of a second source but refuses with the failure named, as a 130 without its rows (spec §7.3). Synthetic data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { stateSources } from "../../src/adapters/bb/periods/state-sources.ts";
import { periodGate } from "../../src/core/periods/gate.ts";
import { recordFiling } from "../settlements/filing.ts";
import { settlementStand } from "../settlements/fixture.ts";

const archive = async (s: Awaited<ReturnType<typeof settlementStand>>, code: string, model: string) => {
  await s.call("taxArchive.add", { kind: "period", id: `p${code}${model}`, taxpayerId: "biz", year: 2026, code });
  await s.call("taxArchive.add", { kind: "document", id: `f${code}${model}`, periodId: `p${code}${model}`, name: `${model}.pdf`, contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await s.call("taxArchive.add", { kind: "declaration", id: `d${code}${model}`, periodId: `p${code}${model}`, model, formVersion: "2026", documentId: `f${code}${model}`,
    filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
};

test("подана 303 за I и только 349 за II: F3 и правило K3c называют один день — 01.07.2026 (ревью хода 2, п. 2)", async t => {
  const s = await settlementStand(t, [], "2026-07-10T10:00:00Z");
  await recordFiling(s.call, "303", 2026, 1, "2026-04-10");
  await archive(s, "2T", "349");
  const db = s.bb.storage.database() as unknown as ImportDatabase;
  const gate = periodGate(stateSources(db), "2026-03-10", "invoice.issue");
  await assert.rejects(s.issue("2026-03-10", [{ description: "Работы", minor: "10000", vat: "domestic" }], {}, false), { code: "invalid",
    message: "I квартал 2026 подан (303): счёт выпускается датой открытого периода — не раньше 01.07.2026." });
  assert.match(gate.text!, /не раньше 01\.07\.2026/u);
});

test("303 II в архиве без своего списка (перенос не выполнен): F3, дата операции и аннулирование отказывают и называют сбой", async t => {
  const s = await settlementStand(t, [], "2026-05-05T10:00:00Z");
  const invoice = await s.issue("2026-05-05", [{ description: "Работы", minor: "10000", vat: "domestic" }]);
  await s.travel("2026-07-10");
  await archive(s, "2T", "303");
  (s.bb.storage.database() as any).exec("DELETE FROM ledger_filed_periods WHERE id = '303:2026:2'");
  const text = "Декларация 303 за II квартал 2026 в архиве AEAT, а её список не записан (перенос не выполнен): запись в этот квартал не принимается — перезапустите Ledger, перенос повторится.";
  await assert.rejects(s.issue("2026-05-20", [{ description: "Работы", minor: "10000", vat: "domestic" }], {}, false), { code: "invalid", message: text });
  const input = { id: invoice.id.slice("manual:".length), on: "2026-07-10", reason: "Ошибка" };
  const done = await s.call("invoices.void", { requestId: randomUUID(), ...input, confirmation: (await s.call("invoices.previewVoid", input)).token });
  assert.equal(done.invoice?.state ?? done.state, "void", "аннулирование датой открытого III — как и было");
});

test("ревью хода 3, п. 1: 303 II в архиве без списка — правило K3c отказывает расходу датой II квартала, называя сбой (сухой режим — строка)", async t => {
  const s = await settlementStand(t, [], "2026-07-10T10:00:00Z");
  await archive(s, "2T", "303");
  const db = s.bb.storage.database() as unknown as ImportDatabase & { exec(sql: string): void };
  db.exec("DELETE FROM ledger_filed_periods WHERE id = '303:2026:2'");
  const gate = periodGate(stateSources(db), "2026-05-20", "expense.create");
  assert.deepEqual([gate.kind, gate.path, gate.text], ["refuse", "Перезапустить Ledger",
    "Декларация 303 за II квартал 2026 в архиве AEAT, а её список не записан (перенос не выполнен): запись в этот квартал не принимается — перезапустите Ledger, перенос повторится."]);
  await s.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "late", supplier: "SYNTHTOOLS SL", category: "other", date: "2026-05-20",
    minor: "12100", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "10000", rate: "21", vatMinor: "2100" } } });
  const { dryLines } = await import("../../src/adapters/bb/periods/dry.ts");
  assert.ok(dryLines(db as never).some(row => row.text === gate.text), "строка сухого режима");
});
