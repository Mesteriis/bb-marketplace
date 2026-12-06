import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createTimeStore } from "../../src/adapters/bb/time/store.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "./fixture.ts";

const pdf = Buffer.from("%PDF-1.4\n% synthetic invoice\n").toString("base64");

test("новая версия расчёта месяца и повторный выпуск через настоящие RPC: один долг, прежний счёт сторнирован, оплата перенесена", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-02", amount: "50.00" }], "2026-12-05T10:00:00Z");
  const { call, bb, pay } = stand;
  // The earlier way with a typed number: a contract without a series code (K1c).
  (bb.storage.database() as unknown as ImportDatabase).exec("DELETE FROM ledger_invoice_series");
  for (const row of [
    { kind: "contractVersion", id: "deal-v1", contractId: "deal", version: 1, startsOn: "2026-11-01", source: "Синтетические условия" },
    { kind: "project", id: "proj", clientId: "client", name: "Синтетический проект" },
    { kind: "rate", id: "rate", contractId: "deal", projectId: "proj", minor: "4500", currency: "EUR", unit: "hour",
      source: "Синтетическая ставка", startsOn: "2026-11-01", endsBefore: null },
  ]) await call("registry.add", row);
  const time = createTimeStore(bb.storage.database() as unknown as ImportDatabase);
  const worklog = (id: string, seconds: number) => time.insert({ id, source: "manual", sourceId: null, state: "submitted", remoteId: null,
    target: { projectId: "proj", contractId: "deal", taskId: "task", jira: null }, startedAt: "2026-11-12T08:00:00Z", seconds, comment: "" });
  async function closeAndIssue(expectedVersion: number, number: string, issuedOn: string) {
    const preview = await call("billing.preview", { contractId: "deal", month: "2026-11", compensations: [] });
    const saved = await call("billing.close", { contractId: "deal", month: "2026-11", compensations: [], expectedVersion,
      expectedDigest: preview.digest });
    await call("billing.attach", { contractId: "deal", month: "2026-11", version: saved.version, kind: "issued", name: `${number}.pdf`,
      number, issuedOn, channel: preview.calculation.kind === "calculated" ? preview.calculation.contract.issuanceChannel : "Makosh Ledger",
      reference: `REF-${number}`, contentBase64: pdf });
    return saved;
  }
  worklog("w1", 7200);
  const first = await closeAndIssue(0, "201", "2026-12-01");
  assert.equal(first.calculation.totalMinor, "9000");
  await pay("r1", [{ invoiceId: "ledger:deal:2026-11:1", minor: "5000" }]);
  worklog("w2", 3600);
  const second = await closeAndIssue(1, "202", "2026-12-03");
  assert.deepEqual([second.version, second.calculation.totalMinor], [2, "13500"]);

  assert.deepEqual(await call("settlements.balances", { clientId: "client" }),
    [{ clientId: "client", contractId: "deal", currency: "EUR", minor: "8500", advanceMinor: "0" }]);
  const invoices = await call("invoices.list", { contractId: "deal" });
  assert.deepEqual(invoices.map((row: any) => [row.id, row.state, row.voided?.reason ?? null]), [
    ["ledger:deal:2026-11:2", "issued", null],
    ["ledger:deal:2026-11:1", "void", "Заменён счётом № 202 по версии 2"],
  ]);
  const rest = async (id: string) => (await call("invoices.get", { id })).restMinor;
  assert.deepEqual([await rest("ledger:deal:2026-11:1"), await rest("ledger:deal:2026-11:2")], ["0", "8500"]);
  const { moves } = await call("settlements.moves", { clientId: "client" });
  assert.deepEqual(moves.map((row: any) => [row.date, row.kind, row.invoiceId, row.minor]), [
    ["2026-12-01", "invoice", "ledger:deal:2026-11:1", "9000"],
    ["2026-12-02", "payment", "ledger:deal:2026-11:1", "-5000"],
    ["2026-12-03", "invoice", "ledger:deal:2026-11:2", "13500"],
    ["2026-12-03", "void", "ledger:deal:2026-11:1", "-9000"],
    // The payment is handed over to the invoice in force: the share on version 2, the storno of the share on version 1.
    ["2026-12-03", "payment", "ledger:deal:2026-11:2", "-5000"],
    ["2026-12-03", "payment", "ledger:deal:2026-11:1", "5000"],
  ]);
  assert.equal((await call("settlements.check")).ok, true);
  // The replaced invoice takes no payment any more; the one in force does.
  assert.deepEqual((await call("settlements.openInvoices", { clientId: "client", contractId: "deal" })).map((row: any) => row.invoiceId),
    ["ledger:deal:2026-11:2"]);
  void randomUUID;
});
