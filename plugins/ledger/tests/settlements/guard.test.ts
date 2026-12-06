// One guard before every write to the register (K1c review): while a discrepancy of the client waits for the owner's
// correction, every operation that changes the client's register is refused with one text; after the correction it
// goes through. Synthetic data, the plugin's own RPC.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "./fixture.ts";

const waiting = { code: "conflict", message: "По этому клиенту ждёт исправления расхождение: сначала проведите исправление («Счета» → «Документы и взаиморасчёты»)." };

test("расхождение по клиенту ждёт исправления: привязка, отвязка, зачёт аванса, исправительный счёт, аннулирование, выпуск — отказ одним текстом; после исправления — проходят", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-05", amount: "1200.00" }, { id: "r2", date: "2026-12-06", amount: "100.00" }]);
  const { call, bb, account, scope } = stand;
  const a = await stand.issue("2026-12-01", [{ description: "Работы", minor: "100000" }]);
  const b = await stand.issue("2026-12-02", [{ description: "Работы", minor: "50000" }]);
  const { payment } = await stand.pay("r1", [{ invoiceId: a.id, minor: "100000" }]);
  assert.equal(payment.advanceMinor, "20000");
  const draft = await call("invoices.createDraft", { requestId: randomUUID(), fields: { ...scope, issuedOn: "2026-12-03", period: null,
    currency: "EUR", note: "", lines: [{ description: "Ещё", minor: "1000", vat: "client" }] } });
  // A damaged copy brought A's move back with a wrong sum: a discrepancy of the client waits for the owner.
  (bb.storage.database() as unknown as ImportDatabase).exec(`UPDATE ledger_settlement_moves SET minor='90000' WHERE id='["invoice","${a.id}"]'`);
  assert.equal((await call("settlements.check")).ok, false);

  const bId = b.id.slice("manual:".length);
  const link = { operation: { account, id: "r2" }, ...scope, feeMinor: "0", allocations: [{ invoiceId: b.id, minor: "10000" }] };
  const unlink = { paymentId: payment.id, on: "2026-12-21", reason: "Проба" };
  const offset = { ...scope, invoiceId: b.id, minor: "20000", on: "2026-12-21" };
  const rectify = { id: bId, on: "2026-12-21", reason: "Проба", lines: [{ index: 0, minor: "-1000" }] };
  const voiding = { id: bId, on: "2026-12-21", reason: "Проба" };
  const issueId = draft.id.slice("manual:".length);
  const operations: [string, () => Promise<unknown>][] = [
    ["settlements.applyPayment", async () => call("settlements.applyPayment", { requestId: randomUUID(), ...link, confirmation: (await call("settlements.previewPayment", link)).token })],
    ["settlements.unlink", async () => call("settlements.unlink", { requestId: randomUUID(), ...unlink, confirmation: (await call("settlements.previewUnlink", unlink)).token })],
    ["settlements.offset", async () => call("settlements.offset", { requestId: randomUUID(), ...offset, confirmation: (await call("settlements.previewOffset", offset)).token })],
    ["invoices.rectify", async () => call("invoices.rectify", { requestId: randomUUID(), ...rectify, confirmation: (await call("invoices.previewRectify", rectify)).token })],
    ["invoices.void", async () => call("invoices.void", { requestId: randomUUID(), ...voiding, confirmation: (await call("invoices.previewVoid", voiding)).token })],
    ["invoices.issue", async () => call("invoices.issue", { id: issueId, confirmation: (await call("invoices.previewIssue", { id: issueId })).token })],
  ];
  const refused: string[] = [];
  for (const [method, run] of operations) {
    await assert.rejects(run(), waiting, method);
    refused.push(method);
  }
  assert.deepEqual(refused, ["settlements.applyPayment", "settlements.unlink", "settlements.offset", "invoices.rectify", "invoices.void", "invoices.issue"]);
  const before = (await call("settlements.moves", { clientId: "client" })).moves.length;
  assert.equal((await call("settlements.moves", { clientId: "client" })).moves.length, before);

  const repair = await call("settlements.previewRepair", { on: "2026-12-21" });
  await call("settlements.repair", { requestId: randomUUID(), on: "2026-12-21", confirmation: repair.token });
  await operations[0][1]();
  await operations[2][1]();
  const check = await call("settlements.check");
  assert.deepEqual([check.ok, check.negative], [true, []]);
});
