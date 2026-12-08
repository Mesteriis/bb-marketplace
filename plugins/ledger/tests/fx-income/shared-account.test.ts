// FX income, slice 2b: the autónomo's one EUR account settles several of their contracts — here one in EUR and one in
// USD. Nothing goes to a contract by itself: a receipt on the account is listed for each contract it can pay, and the owner
// picks the contract when linking it. The salary contour keeps one account, one contract. Literals; synthetic data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { sharedStand } from "./fixture.ts";

test("Договор в USD привязывается к счёту в EUR, у которого уже есть договор в EUR и банковская история", async t => {
  const stand = await sharedStand(t, [{ id: "r0", date: "2026-10-12", amount: "500.00" }]);
  assert.deepEqual(await stand.bindDevco(), { clientId: "devco", contractId: "devco", contour: "autonomo", currency: "USD", accountId: stand.account });
  assert.deepEqual(await stand.call("registry.settlementForContract", { clientId: "acme", contractId: "acme" }),
    { clientId: "acme", contractId: "acme", contour: "autonomo", currency: "EUR", accountId: stand.account });
  // A single answer for an account with two contracts does not exist: the owner picks the contract.
  await assert.rejects(stand.call("registry.settlementByAccount", { accountId: stand.account }),
    { message: "Расчётный счёт обслуживает несколько договоров: договор выбирают при привязке поступления." });
});

test("Зарплатный договор не делит счёт с договором autónomo — и наоборот", async t => {
  const stand = await sharedStand(t, []);
  await stand.call("registry.add", { kind: "client", id: "employer", businessId: "biz", name: "Synthetic Employer", country: "ES", taxId: "B00000000", taxKind: "es_business",
    address: "Calle Empleo 1, València" });
  await stand.call("registry.add", { kind: "contract", id: "job", clientId: "employer", reference: "Contrato laboral", conversion: { kind: "none" } });
  await assert.rejects(stand.call("registry.setSettlement", { clientId: "employer", contractId: "job", contour: "employment", currency: "EUR", accountId: stand.account }),
    { message: "Расчётный счёт уже связан с другим договором." });
  await assert.rejects(stand.call("registry.setSettlement", { clientId: "devco", contractId: "devco", contour: "employment", currency: "USD", accountId: stand.account }),
    { message: "Расчётный счёт уже связан с другим договором." });
});

test("Общий счёт: выписка импортируется, поступление видно обоим договорам, договор выбирает владелец; после привязки оно уходит из списка", async t => {
  const stand = await sharedStand(t, [{ id: "r0", date: "2026-10-12", amount: "500.00" }]);
  await stand.bindDevco();
  const devcoInvoice = await stand.issue("devco", "2026-11-03", "360000");
  const preview = await stand.importReceipts([{ id: "r1", date: "2026-11-20", amount: "3300.00" }]);
  assert.deepEqual(preview.counts, { insert: 1, same: 0, conflict: 0 });
  const unmatched = async (contractId: string) => (await stand.call<{ id: string }[]>("bank.unmatched", { account: stand.account, clientId: contractId, contractId }))
    .map(row => row.id).sort();
  assert.deepEqual([await unmatched("acme"), await unmatched("devco")], [["r0", "r1"], ["r0", "r1"]]);
  const input = { operation: { account: stand.account, id: "r1" }, clientId: "devco", contractId: "devco", feeMinor: "1524", coveredMinor: "360000",
    allocations: [{ invoiceId: devcoInvoice.id, minor: "360000" }] };
  const { token } = await stand.call("settlements.previewPayment", input);
  await stand.call("settlements.applyPayment", { requestId: randomUUID(), ...input, confirmation: token });
  assert.deepEqual([await unmatched("acme"), await unmatched("devco")], [["r0"], ["r0"]]);
  // The other contract cannot take the receipt any more.
  await assert.rejects(stand.call("settlements.previewPayment", { operation: { account: stand.account, id: "r1" }, clientId: "acme", contractId: "acme",
    feeMinor: "0", allocations: [] }), { message: "Поступление уже связано со счетами." });
});

test("Общий счёт: лента активности показывает подтверждённую сверку счёта, как при одном договоре", async t => {
  const stand = await sharedStand(t, [{ id: "r0", date: "2026-10-12", amount: "500.00" }]);
  // A link of the earlier 1:1 reconciliation on the account (what the activity lists for a bank), written as it stored one.
  const db = stand.bb.storage.database() as unknown as { prepare(sql: string): { run(...values: unknown[]): unknown } };
  db.prepare(`INSERT INTO ledger_bank_payments (account, id, archive, year, number, net_minor, fee_minor, token, receipt)
    VALUES (?, 'r0', 'synthetic', 2026, '7', '50000', '0', 'token', '{}')`).run(stand.account);
  const before = (await stand.call<{ id: string }[]>("workspace.activity")).filter(row => row.id.startsWith("bank:")).map(row => row.id);
  await stand.bindDevco();
  const after = (await stand.call<{ id: string }[]>("workspace.activity")).filter(row => row.id.startsWith("bank:")).map(row => row.id);
  assert.equal(before.length, 1);
  assert.deepEqual(after, before);
});
