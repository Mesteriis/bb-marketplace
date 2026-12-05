import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { receiptJson, warnMalformedReceipts } from "../../src/adapters/bb/reconciliation/receipt-json.ts";
import { discrepancies } from "../../src/adapters/bb/settlements/pending.ts";
import { settlementStand } from "./fixture.ts";

test("квитанция сверки не в JSON: чтение её пропускает, журнал называет число, запрос не падает", () => {
  const sqlite = new DatabaseSync(":memory:");
  const db = sqlite as unknown as ImportDatabase;
  sqlite.exec("CREATE TABLE ledger_bank_payments (account TEXT, id TEXT, receipt TEXT)");
  sqlite.exec(`INSERT INTO ledger_bank_payments VALUES ('a', '1', '{"selection":{"clientId":"c"}}'), ('a', '2', 'Синтетика')`);
  assert.throws(() => sqlite.prepare("SELECT json_extract(p.receipt, '$.selection.clientId') AS c FROM ledger_bank_payments p").all());
  assert.deepEqual(sqlite.prepare(`SELECT p.id, json_extract(${receiptJson("p")}, '$.selection.clientId') AS c FROM ledger_bank_payments p ORDER BY p.id`).all()
    .map(row => [row.id, row.c]), [["1", "c"], ["2", null]]);
  const warnings: string[] = [];
  assert.equal(warnMalformedReceipts(db, "ledger_bank_payments", message => warnings.push(message)), 1);
  assert.deepEqual(warnings, ["Ledger: квитанций сверки не в формате JSON в ledger_bank_payments: 1; они пропущены при чтении."]);
});

test("активность договора и «Обзор» читаются при квитанции не в JSON", async t => {
  const { call, bb, account } = await settlementStand(t, [{ id: "r1", date: "2026-12-02", amount: "10.00" }], "2026-12-05T10:00:00Z");
  (bb.storage.database() as unknown as ImportDatabase).prepare(`INSERT INTO ledger_bank_payments (account, id, archive, year, number, net_minor,
    fee_minor, token, receipt) VALUES (?, 'r1', 'synthetic', 2026, 1, '1000', '0', ?, 'Синтетика')`).run(account, "0".repeat(64));
  const reporting = await call("workspace.reporting", { clientId: "client", contractId: "deal" });
  assert.ok(Array.isArray(reporting.insights));
  const overview = await call("workspace.overview", { clientId: "client", contractId: "deal", month: "2026-12" });
  assert.deepEqual(overview.problems, []);
});

test("число расхождений согласовано: 1 расхождение, 3 расхождения, 5 расхождений, 11 и 21", () => {
  assert.deepEqual([1, 3, 5, 11, 12, 21, 22, 25, 101].map(discrepancies),
    ["1 расхождение", "3 расхождения", "5 расхождений", "11 расхождений", "12 расхождений", "21 расхождение", "22 расхождения",
      "25 расхождений", "101 расхождение"]);
});
