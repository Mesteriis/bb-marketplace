import assert from "node:assert/strict";
import { test } from "node:test";
import { createOperationCall } from "../../src/adapters/bb/operation-screens/session.ts";
import { createBankActions } from "../../src/adapters/bb/operation-screens/bank.ts";
import { setup } from "../server/fixture.ts";
import type { LedgerSession } from "../../src/adapters/bb/client/index.ts";

test("switching to a new session with identical scopes discards pending and subsequent results", async () => {
  const first: LedgerSession = { scopes: ["expenses"], expiresAt: Date.now() + 60_000 };
  let active: LedgerSession | null = first;
  let release!: (value: unknown) => void;
  let calls = 0;
  const call = createOperationCall({
    getSession: () => active,
    call: async () => { calls++; return new Promise(resolve => { release = resolve; }); },
  }, first);
  await assert.rejects(call("archive", "bank.unmatched", { account: "demo" }), { code: "forbidden" });
  const result = call("expenses", "expense_list", { projectId: "demo" });
  active = { ...first };
  release([{ supplier: "Учебный поставщик" }]);
  await assert.rejects(result, { code: "session_ended" });
  await assert.rejects(call("expenses", "expense_list"), { code: "session_ended" });
  assert.equal(calls, 1);
});

test("bank confirmation persists the reason and refreshes the same account before resolving", async t => {
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const active: LedgerSession = { scopes: ["archive"], expiresAt: Date.now() + 60_000 };
  const call = createOperationCall({
    getSession: () => active,
    call: (method, input) => rpc(method, { ...input, token }),
  }, active);
  const rows: unknown[] = [];
  const invoice = { archive: "demo", year: 2026, number: 5 };
  bb.storage.database().prepare<[Uint8Array, Uint8Array]>(
    "INSERT INTO imported_invoices VALUES ('demo', 2026, 5, '2026-10', 'EUR', '10000', ?, 'record', ?, 'pdf')",
  ).run(new Uint8Array(), new Uint8Array());
  const operation = { account: "demo", id: "payment" };
  const actions = createBankActions(call, ["demo"], [invoice], state => rows.push(state));
  const csv = "id,date,amount,currency,description\npayment,2026-10-12,59.50,EUR,Synthetic";
  const preview = await actions.previewImport("demo", csv);
  await actions.applyImport("demo", csv, preview.token);
  assert.deepEqual(rows.at(-1), { status: "ready", rows: [
    { ...operation, date: "2026-10-12", minor: "5950", currency: "EUR", description: "Synthetic" },
  ] });
  const proposal = await actions.propose(operation, invoice, "50");
  await assert.rejects(actions.confirm({ ...operation, account: "other" }, invoice, "50", proposal.token, "partial_payment_with_fee"),
    { code: "forbidden" });
  await assert.rejects(actions.confirm(operation, { ...invoice, number: 6 }, "50", proposal.token, "partial_payment_with_fee"),
    { code: "forbidden" });
  await actions.confirm(operation, invoice, "50", proposal.token, "partial_payment_with_fee");
  assert.deepEqual(rows.slice(-2), [{ status: "loading" }, { status: "ready", rows: [] }]);
  assert.deepEqual(await rpc("bank.balance", { ...invoice, token }), {
    currency: "EUR", totalMinor: "10000", paidMinor: "6000", netMinor: "5950", feeMinor: "50", remainingMinor: "4000",
  });
  const saved = bb.storage.database().prepare<[], { reason: string }>(
    "SELECT json_extract(receipt, '$.reason') AS reason FROM ledger_bank_payments",
  ).get();
  assert.equal(saved?.reason, "partial_payment_with_fee");
});
