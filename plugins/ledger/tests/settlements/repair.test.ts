import assert from "node:assert/strict";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { postSettlements } from "../../src/adapters/bb/settlements/register.ts";
import { settlementStand } from "./fixture.ts";
import { legacyArchive, seedLegacy } from "./legacy-seed.ts";

test("перенос архива MacTower на договор другого клиента: расхождение до подтверждения, исправление сторно и доначислением, ничего не удалено", async t => {
  const { call, bb, account } = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  const db = bb.storage.database() as unknown as ImportDatabase;
  seedLegacy(db, "deal", account, "mactower");
  assert.equal(postSettlements(db, "2026-12-05T10:00:00.000Z"), 13);
  const before = db.prepare("SELECT id, minor, posted_at FROM ledger_settlement_moves ORDER BY rowid").all().map(row => ({ ...row }));

  await call("registry.add", { kind: "client", id: "client2", businessId: "biz", name: "Второй клиент" });
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" } });
  await call("registry.add", { kind: "contract", id: "deal2", clientId: "client2", reference: "Договор 2", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  const check = await call("settlements.check");
  assert.deepEqual([check.ok, check.changed.length, check.missing.length, check.extra.length], [false, 6, 0, 0]);
  // Until the owner confirms nothing moves: posting writes nothing over a changed base.
  assert.equal(postSettlements(db, "2026-12-05T11:00:00.000Z"), 0);

  const preview = await call("settlements.previewRepair", { on: "2026-12-05" });
  assert.deepEqual([preview.steps.length, preview.moves, preview.steps.every((step: any) => step.action === "replace"),
    preview.steps.map((step: any) => `${step.before.contractId}→${step.after.contractId}`)[0]], [6, 12, true, "deal→deal2"]);
  const requestId = "0f9b6f0e-6a4b-4b6f-9a1c-1f0d2c3b4a51";
  const repaired = await call("settlements.repair", { requestId, on: "2026-12-05", confirmation: preview.token });
  assert.deepEqual(await call("settlements.repair", { requestId, on: "2026-12-05", confirmation: preview.token }), repaired);
  assert.equal((await call("settlements.check")).ok, true);
  // MacTower № 1–3 (1 800,00) and their payments (1 100,00) now belong to the second client: 700,00 there, 4 400,00 left.
  assert.deepEqual(await call("settlements.balances"), [
    { clientId: "client", contractId: "deal", currency: "EUR", minor: "440000", advanceMinor: "0" },
    { clientId: "client2", contractId: "deal2", currency: "EUR", minor: "70000", advanceMinor: "0" },
  ]);
  const after = db.prepare("SELECT id, minor, posted_at FROM ledger_settlement_moves ORDER BY rowid").all().map(row => ({ ...row }));
  assert.deepEqual(after.slice(0, before.length), before);
  assert.equal(after.length, 13 + 12);
  await assert.rejects(call("settlements.repair", { requestId: "1f9b6f0e-6a4b-4b6f-9a1c-1f0d2c3b4a51", on: "2026-12-05",
    confirmation: preview.token }), { code: "conflict" });
});
