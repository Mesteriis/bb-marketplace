// «Взаиморасчёты не сверены» sees a change committed by another connection of the same file (tech audit 17).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { pendingCount } from "../../src/adapters/bb/settlements/pending.ts";
import { openSettlementTables, postSettlements } from "../../src/adapters/bb/settlements/register.ts";

test("аудит тех-17: изменение движения во втором соединении — индикатор первого видит расхождение", t => {
  const dir = mkdtempSync(join(tmpdir(), "ledger-pending-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "ledger.sqlite");
  const first = new DatabaseSync(file) as unknown as ImportDatabase;
  const second = new DatabaseSync(file) as unknown as ImportDatabase;
  openSettlementTables(first);
  postSettlements(first, "2026-12-01T10:00:00.000Z");
  assert.equal(pendingCount(first), 0);
  second.exec(`INSERT INTO ledger_settlement_moves VALUES ('m1', 'c', 'd', 'EUR', '2026-12-01', 'invoice', 'x', 'x', '100', NULL, 'p', 'm1')`);
  assert.equal(pendingCount(first), 1);
});
