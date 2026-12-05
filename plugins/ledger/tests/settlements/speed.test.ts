import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { balancesOf, turnoverOf } from "../../src/core/settlements/balance.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { openSettlementTables, storedMoves } from "../../src/adapters/bb/settlements/register.ts";
import { clientBalances } from "../../src/adapters/bb/settlements/receivables.ts";

test("остаток клиента и список движений на 20 000 операций и 500 счетах — не дольше 100 мс; часть «Обзора» — меньше 20 мс", () => {
  const sqlite = new DatabaseSync(":memory:");
  const db = sqlite as unknown as ImportDatabase;
  openSettlementTables(db);
  const insert = db.prepare(`INSERT INTO ledger_settlement_moves VALUES (?, ?, ?, 'EUR', ?, ?, ?, ?, ?, NULL, 'x', 'b')`);
  sqlite.exec("BEGIN");
  for (let index = 0; index < 500; index++) {
    insert.run(`invoice-${index}`, `client-${index % 10}`, `deal-${index % 10}`, `2026-${String(1 + index % 12).padStart(2, "0")}-15`,
      "invoice", `inv-${index}`, `inv-${index}`, "100000");
  }
  for (let index = 0; index < 20_000; index++) {
    const invoice = index % 500;
    insert.run(`payment-${index}`, `client-${invoice % 10}`, `deal-${invoice % 10}`, `2026-${String(1 + index % 12).padStart(2, "0")}-20`,
      "payment", `inv-${invoice}`, `pay-${index}`, "-100");
  }
  sqlite.exec("COMMIT");
  // The best of three runs: the suite runs files in parallel and a single run may wait for the CPU.
  const timed = <T>(run: () => T) => {
    let best = Infinity;
    let result: T | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      const started = performance.now();
      result = run();
      best = Math.min(best, performance.now() - started);
    }
    return { result: result as T, elapsed: best };
  };
  const client = timed(() => {
    const moves = storedMoves(db, { clientId: "client-3" });
    return { moves, balance: balancesOf(moves), turnover: turnoverOf(moves, "2026-06-01", "2026-06-30") };
  });
  // 50 invoices of 1 000,00 € less 50 × 40 payments of 1,00 €.
  assert.deepEqual(client.result.balance, [{ clientId: "client-3", contractId: "deal-3", currency: "EUR", minor: "4800000" }]);
  assert.equal(client.result.moves.length, 2050);
  assert.equal(client.result.turnover.length, 1);
  const all = timed(() => clientBalances(db));
  assert.equal(all.result.length, 10);
  assert.deepEqual(all.result[3], { clientId: "client-3", currency: "EUR", minor: "4800000", advanceMinor: "0" });
  // «Обзор» adds exactly this read of one contract: it must cost under 20 ms.
  const overview = timed(() => clientBalances(db, { clientId: "client-3", contractId: "deal-3" }));
  assert.deepEqual(overview.result, [{ clientId: "client-3", currency: "EUR", minor: "4800000", advanceMinor: "0" }]);
  assert.ok(overview.elapsed < 20, `часть «Обзора»: ${overview.elapsed.toFixed(1)} мс`);
  assert.ok(client.elapsed < 100, `остаток и движения клиента: ${client.elapsed.toFixed(1)} мс`);
  assert.ok(all.elapsed < 100, `остатки всех клиентов: ${all.elapsed.toFixed(1)} мс`);
});
