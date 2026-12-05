// The accounting core at volume (tech audit 23): 5 000 invoices of Ledger and 20 000 payments (25 000 moves) over ten
// contracts. Reads ≤ 200 ms (kept per database version), posting again without a change ≤ 100 ms — the best of three warm runs (the suite runs
// files in parallel). The data: one invoice and one payment made through the RPC, their bodies copied in SQL.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { postSettlements } from "../../src/adapters/bb/settlements/register.ts";
import { settlementStand } from "./fixture.ts";

test("скорость K1: 5 000 счетов и 25 000 движений — чтения ≤ 200 мс, повторное проведение без изменений ≤ 100 мс", { timeout: 600_000 }, async t => {
  const stand = await settlementStand(t, [{ id: "r0", date: "2026-12-02", amount: "1.00" }], "2026-12-21T10:00:00Z");
  const { call, bb, account } = stand;
  const db = bb.storage.database() as unknown as ImportDatabase;
  const invoice = await stand.issue("2026-12-01", [{ description: "Работы", minor: "100000" }]);
  await stand.pay("r0", [{ invoiceId: invoice.id, minor: "100" }]);
  const body = JSON.parse(String(db.prepare("SELECT body FROM ledger_invoices WHERE state='issued'").get()!.body));
  const payment = JSON.parse(String(db.prepare("SELECT body FROM ledger_settlement_payments").get()!.body));
  const insertInvoice = db.prepare("INSERT INTO ledger_invoices (id, state, body) VALUES (?, 'issued', ?)");
  const insertPayment = db.prepare("INSERT INTO ledger_settlement_payments (id, account, operation_id, body) VALUES (?, ?, ?, ?)");
  const insertOperation = db.prepare("INSERT INTO ledger_bank_operations (account, id, date, minor, currency, description) SELECT account, ?, date, minor, currency, description FROM ledger_bank_operations WHERE id='r0'");
  db.exec("BEGIN");
  const ids: string[] = [];
  for (let index = 2; index <= 5000; index++) {
    const id = randomUUID();
    ids.push(id);
    insertInvoice.run(id, JSON.stringify({ ...body, id, number: { ...body.number, n: index } }));
  }
  for (let index = 1; index < 20_000; index++) {
    const id = randomUUID();
    const operation = `op-${index}`;
    insertOperation.run(operation);
    insertPayment.run(id, account, operation, JSON.stringify({ ...payment, id, operationId: operation,
      allocations: [{ invoiceId: `manual:${ids[index % ids.length]}`, minor: "100" }] }));
  }
  db.exec("COMMIT");
  postSettlements(db, "2026-12-21T10:00:00.000Z");
  assert.equal(Number(db.prepare("SELECT count(*) AS n FROM ledger_settlement_moves").get()!.n), 25_000);
  const timed = async <T>(run: () => Promise<T> | T) => {
    let best = Infinity;
    let result: T | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      const started = performance.now();
      result = await run();
      best = Math.min(best, performance.now() - started);
    }
    return { result: result as T, elapsed: best };
  };
  const scope = { clientId: "client", contractId: "deal" };
  // The first read after a change (nothing kept yet): the register is computed again from the documents — printed for
  // the report and bounded loosely (≤ 1 000 ms; ~0.1–0.5 s on the maintainer's machine).
  const cold: Record<string, number> = {};
  for (const [name, input] of [["settlements.openInvoices", scope], ["settlements.check", {}], ["invoices.list", scope]] as const) {
    db.exec("CREATE TABLE IF NOT EXISTS zz_touch (n INTEGER); INSERT INTO zz_touch VALUES (1)");
    const started = performance.now();
    await call(name, input);
    cold[name] = Math.round(performance.now() - started);
  }
  console.log(`холодные чтения после изменения: ${JSON.stringify(cold)}`);
  const coldSlow = Object.entries(cold).filter(([, elapsed]) => elapsed > 1000).map(([name, elapsed]) => `${name}: ${elapsed} мс`);
  assert.deepEqual(coldSlow, [], coldSlow.join(", "));
  const measured = {
    "settlements.openInvoices": await timed(() => call("settlements.openInvoices", scope)),
    "settlements.check": await timed(() => call("settlements.check")),
    "settlements.balances": await timed(() => call("settlements.balances")),
    "invoices.list": await timed(() => call("invoices.list", scope)),
    "settlements.moves": await timed(() => call("settlements.moves", { clientId: "client" })),
  };
  const posting = await timed(() => postSettlements(db, "2026-12-21T11:00:00.000Z"));
  assert.equal(posting.result, 0);
  assert.equal((measured["settlements.openInvoices"].result as unknown[]).length, 5000);
  const slow = Object.entries(measured).filter(([, value]) => value.elapsed > 200).map(([name, value]) => `${name}: ${value.elapsed.toFixed(0)} мс`);
  assert.deepEqual(slow, [], slow.join(", "));
  assert.ok(posting.elapsed <= 100, `повторное проведение: ${posting.elapsed.toFixed(0)} мс`);
});
