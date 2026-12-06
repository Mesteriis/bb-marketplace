// A payment belongs to its bank receipt and is spread over invoices. When an invoice is replaced by a newer version,
// voided or moved to another client's contract, one distribution hands its payments over: to the invoice in force, never
// above its rest; the excess is the advance of the contract the payment now belongs to. Through the plugin's own RPC.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { postSettlements } from "../../src/adapters/bb/settlements/register.ts";
import { createTimeStore } from "../../src/adapters/bb/time/store.ts";
import { settlementStand } from "./fixture.ts";
import { legacyArchive, seedInvoices } from "./legacy-seed.ts";

const pdf = Buffer.from("%PDF-1.4\n% synthetic invoice\n").toString("base64");

async function monthStand(t: TestContext, receipts: { id: string; date: string; amount: string }[]) {
  const stand = await settlementStand(t, receipts, "2026-12-05T10:00:00Z");
  const { call, bb } = stand;
  // The earlier way with a typed number: a contract without a series code (K1c).
  (bb.storage.database() as unknown as ImportDatabase).exec("DELETE FROM ledger_invoice_series");
  for (const row of [
    { kind: "contractVersion", id: "deal-v1", contractId: "deal", version: 1, startsOn: "2026-11-01", source: "Синтетические условия" },
    { kind: "project", id: "proj", clientId: "client", name: "Синтетический проект" },
    { kind: "rate", id: "rate", contractId: "deal", projectId: "proj", minor: "4500", currency: "EUR", unit: "hour",
      source: "Синтетическая ставка", startsOn: "2026-11-01", endsBefore: null },
  ]) await call("registry.add", row);
  const time = createTimeStore(bb.storage.database() as unknown as ImportDatabase);
  const worklog = (id: string, seconds: number) => {
    const entry = { id, source: "manual" as const, sourceId: null, state: "submitted" as const, remoteId: null,
      target: { projectId: "proj", contractId: "deal", taskId: "task", jira: null }, startedAt: "2026-11-12T08:00:00Z", seconds, comment: "" };
    if (time.get(id)) time.update(entry, "submitted");
    else time.insert(entry);
  };
  async function closeAndIssue(expectedVersion: number, number: string, issuedOn: string) {
    const preview = await call("billing.preview", { contractId: "deal", month: "2026-11", compensations: [] });
    const saved = await call("billing.close", { contractId: "deal", month: "2026-11", compensations: [], expectedVersion,
      expectedDigest: preview.digest });
    await call("billing.attach", { contractId: "deal", month: "2026-11", version: saved.version, kind: "issued", name: `${number}.pdf`,
      number, issuedOn, channel: preview.calculation.kind === "calculated" ? preview.calculation.contract.issuanceChannel : "Makosh Ledger", reference: `REF-${number}`, contentBase64: pdf });
    return saved.calculation.totalMinor as string;
  }
  const rest = async (id: string) => (await call("invoices.get", { id })).restMinor;
  return { ...stand, worklog, closeAndIssue, rest };
}

test("версия 1 на 90,00 оплачена полностью, версия 2 на 45,00: v2 оплачен (остаток 0), 45,00 — аванс, сверено без ручного исправления", async t => {
  const { call, pay, worklog, closeAndIssue, rest } = await monthStand(t, [{ id: "r1", date: "2026-12-02", amount: "90.00" }]);
  worklog("w1", 7200);
  assert.equal(await closeAndIssue(0, "301", "2026-12-01"), "9000");
  await pay("r1", [{ invoiceId: "ledger:deal:2026-11:1", minor: "9000" }]);
  worklog("w1", 3600);
  assert.equal(await closeAndIssue(1, "302", "2026-12-03"), "4500");

  assert.deepEqual([await rest("ledger:deal:2026-11:1"), await rest("ledger:deal:2026-11:2")], ["0", "0"]);
  assert.deepEqual(await call("settlements.balances", { clientId: "client" }),
    [{ clientId: "client", contractId: "deal", currency: "EUR", minor: "-4500", advanceMinor: "4500" }]);
  const check = await call("settlements.check");
  assert.deepEqual([check.ok, check.negative, check.changed, check.missing, check.extra], [true, [], [], [], []]);
  assert.equal((await call("settlements.previewRepair", { on: "2026-12-05" })).steps.length, 0);
  const { moves } = await call("settlements.moves", { clientId: "client" });
  assert.deepEqual(moves.filter((row: any) => row.date === "2026-12-03").map((row: any) => [row.kind, row.invoiceId, row.minor]), [
    ["invoice", "ledger:deal:2026-11:2", "4500"],
    ["void", "ledger:deal:2026-11:1", "-9000"],
    ["payment", "ledger:deal:2026-11:2", "-4500"],
    ["advance", null, "-4500"],
    ["payment", "ledger:deal:2026-11:1", "9000"],
  ]);
  void randomUUID;
});

test("три версии месяца, оплаты по v1 и v2: долг верный, регистр сверен сразу, отрицательных остатков нет", async t => {
  const { call, pay, worklog, closeAndIssue, rest } = await monthStand(t, [{ id: "r1", date: "2026-12-02", amount: "50.00" },
    { id: "r2", date: "2026-12-04", amount: "20.00" }]);
  worklog("w1", 7200);
  assert.equal(await closeAndIssue(0, "311", "2026-12-01"), "9000");
  await pay("r1", [{ invoiceId: "ledger:deal:2026-11:1", minor: "5000" }]);
  worklog("w2", 3600);
  assert.equal(await closeAndIssue(1, "312", "2026-12-03"), "13500");
  await pay("r2", [{ invoiceId: "ledger:deal:2026-11:2", minor: "2000" }]);
  worklog("w3", 3600);
  assert.equal(await closeAndIssue(2, "313", "2026-12-05"), "18000");

  assert.deepEqual([await rest("ledger:deal:2026-11:1"), await rest("ledger:deal:2026-11:2"), await rest("ledger:deal:2026-11:3")],
    ["0", "0", "11000"]);
  assert.deepEqual(await call("settlements.balances", { clientId: "client" }),
    [{ clientId: "client", contractId: "deal", currency: "EUR", minor: "11000", advanceMinor: "0" }]);
  const check = await call("settlements.check");
  assert.deepEqual([check.ok, check.negative, check.changed], [true, [], []]);
  assert.equal((await call("settlements.previewRepair", { on: "2026-12-05" })).steps.length, 0);
});

test("архив с оплаченным счётом 700,00 перенесён на договор другого клиента: счёт и оплата переходят вместе; снятие закрепления — «без договора»", async t => {
  const { call, bb, account, pay } = await settlementStand(t, [{ id: "r1", date: "2026-04-10", amount: "700.00" }], "2026-12-05T10:00:00Z");
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  const db = bb.storage.database() as unknown as ImportDatabase;
  seedInvoices(db, "deal", account, "mactower", { issued: [], imported: [{ number: 3, period: "2026-03", minor: "70000" }], payments: [] });
  postSettlements(db, "2026-12-05T10:00:00.000Z");
  const archived = `imported:${legacyArchive}:2026:3`;
  await pay("r1", [{ invoiceId: archived, minor: "70000" }]);
  await call("registry.add", { kind: "client", id: "client2", businessId: "biz", name: "Второй клиент", country: "DE", address: "Beispielweg 2, 10117 Berlin",
    taxId: "DE888888888", taxKind: "eu_business" });
  await call("registry.add", { kind: "contract", id: "deal2", clientId: "client2", reference: "Договор 2", conversion: { kind: "none" } });
  const series = { contractId: "deal2", code: "DEAL2", lastBefore: { year: 2026, n: 0 } };
  await call("invoices.setSeries", { ...series, confirmation: (await call("invoices.previewSeries", series)).token });
  const draft = await call("invoices.createDraft", { requestId: randomUUID(), fields: { clientId: "client2", contractId: "deal2", 
    issuedOn: "2026-12-01", period: null, currency: "EUR", note: "", lines: [{ description: "Работы", minor: "50000", vat: "client" }] } });
  const id = draft.id.slice("manual:".length);
  await call("invoices.issue", { id, confirmation: (await call("invoices.previewIssue", { id })).token });

  // The archive moves to the second client's contract: until the owner confirms, nothing is posted over it.
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" } });
  await call("registry.update", { kind: "contract", id: "deal2", clientId: "client2", reference: "Договор 2", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  const waiting = await call("settlements.check");
  assert.deepEqual([waiting.ok, waiting.negative], [false, []]);
  const preview = await call("settlements.previewRepair", { on: "2026-12-05" });
  await call("settlements.repair", { requestId: randomUUID(), on: "2026-12-05", confirmation: preview.token });
  assert.deepEqual(await call("settlements.balances"), [
    { clientId: "client", contractId: "deal", currency: "EUR", minor: "0", advanceMinor: "0" },
    { clientId: "client2", contractId: "deal2", currency: "EUR", minor: "50000", advanceMinor: "0" },
  ]);
  assert.equal((await call("invoices.get", { id: archived })).restMinor, "0");
  const moved = await call("settlements.check");
  assert.deepEqual([moved.ok, moved.negative, moved.unassignedPayments], [true, [], []]);
  assert.equal((await call("settlements.previewRepair", { on: "2026-12-05" })).steps.length, 0);

  // No contract claims the archive: the invoice and its payment leave every balance, the guard names them apart.
  await call("registry.update", { kind: "contract", id: "deal2", clientId: "client2", reference: "Договор 2", conversion: { kind: "none" } });
  const unbound = await call("settlements.previewRepair", { on: "2026-12-05" });
  await call("settlements.repair", { requestId: randomUUID(), on: "2026-12-05", confirmation: unbound.token });
  assert.deepEqual(await call("settlements.balances"), [
    { clientId: "client", contractId: "deal", currency: "EUR", minor: "0", advanceMinor: "0" },
    { clientId: "client2", contractId: "deal2", currency: "EUR", minor: "50000", advanceMinor: "0" },
  ]);
  const check = await call("settlements.check");
  assert.deepEqual([check.ok, check.negative, check.unassigned, check.unassignedPayments.length], [true, [], [archived], 1]);
});
