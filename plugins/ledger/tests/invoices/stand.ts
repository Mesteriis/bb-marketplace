// A closed month and a Ledger invoice of it, through the plugin's own RPC (synthetic data).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { createTimeStore } from "../../src/adapters/bb/time/store.ts";
import type { settlementStand } from "../settlements/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;

/** A closed November: one hour at 5 854,68 €. */
export async function closedMonth(stand: Stand) {
  const { call, bb } = stand;
  for (const row of [
    { kind: "contractVersion", id: "deal-v1", contractId: "deal", version: 1, startsOn: "2026-11-01", source: "Синтетические условия" },
    { kind: "project", id: "proj", clientId: "client", name: "Синтетический проект" },
    { kind: "rate", id: "rate", contractId: "deal", projectId: "proj", minor: "585468", currency: "EUR", unit: "hour",
      source: "Синтетическая ставка", startsOn: "2026-11-01", endsBefore: null },
  ]) await call("registry.add", row);
  createTimeStore(bb.storage.database() as unknown as ImportDatabase).insert({ id: "w1", source: "manual", sourceId: null, state: "submitted",
    remoteId: null, target: { projectId: "proj", contractId: "deal", taskId: "task", jira: null }, startedAt: "2026-11-12T08:00:00Z", seconds: 3600, comment: "" });
  const preview = await call("billing.preview", { contractId: "deal", month: "2026-11", compensations: [] });
  await call("billing.close", { contractId: "deal", month: "2026-11", compensations: [], expectedVersion: 0, expectedDigest: preview.digest });
}

/** A draft from the closed month with a markup of 2 001,32 €, dated 01.12.2026; its id without the prefix. */
export async function draftOfMonth(stand: Stand) {
  const { call } = stand;
  const draft = await call("invoices.draftFromMonth", { requestId: randomUUID(), contractId: "deal", month: "2026-11" });
  assert.deepEqual(draft.lines.map((line: any) => [line.kind, line.description, line.minor]), [["calculation", "Расчёт за 11.2026", "585468"]]);
  const id = draft.id.slice("manual:".length);
  await call("invoices.updateDraft", { id, expectedRevision: 1, fields: { clientId: "client", contractId: "deal", issuedOn: "2026-12-01",
    period: "2026-11", currency: "EUR", note: "", lines: [
      { kind: "calculation", description: "Расчёт за 11.2026", minor: "585468", vat: "client", calculation: { month: "2026-11", version: 1 } },
      { kind: "markup", description: "Надбавка по согласованию с клиентом", minor: "200132", vat: "client" },
    ] } });
  return id;
}

/** The same draft issued. */
export async function invoiceOfMonth(stand: Stand) {
  const id = await draftOfMonth(stand);
  const { token } = await stand.call("invoices.previewIssue", { id });
  return stand.call("invoices.issue", { id, confirmation: token });
}

