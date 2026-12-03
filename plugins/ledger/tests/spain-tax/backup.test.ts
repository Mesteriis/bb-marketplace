import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { capture, decode, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import type { SupplierView, VatQuarterView } from "../../src/core/spain-tax/contract.ts";
import { setup } from "../server/fixture.ts";

// Captured with the snapshot code of be66eb42 from a synthetic profile: a business BBVA account (EUR) with a cloud
// debit marked autónomo (200,00 €, «SYNTHCLOUD INC») and a personal café. No «Налоги Испании» tables.
const oldSnapshot = readFileSync(new URL("./fixtures/snapshot-be66eb42.json", import.meta.url));

async function profile(t: TestContext) {
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = <T = unknown>(method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<T>;
  const storage = bb.storage.database();
  const db = { exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  return { call, db };
}

test("копии: снимок be66eb42 восстанавливается без решений; поставщик снова не классифицирован", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const target = await profile(t);
  const snapshot = decode(oldSnapshot);
  const counts = preview(target.db, snapshot);
  assert.deepEqual([counts.ledger_bank_operations, counts.ledger_spain_tax_suppliers, counts.ledger_tax_residence], [2, 0, 0]);
  restore(target.db, snapshot);
  const { rows } = await target.call<{ rows: SupplierView[] }>("spainTax.suppliers", { year: 2026 });
  assert.deepEqual(rows.map(row => [row.key, row.totalMinor, row.decision]), [["synthcloud", "20000", null]]);
});

test("копии: новый снимок с решениями восстанавливается; испорченное решение отклоняется проверкой", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const source = await profile(t);
  restore(source.db, decode(oldSnapshot));
  await source.call("spainTax.classify", { key: "synthcloud", place: "non_eu", country: "US", vatNumber: null });
  source.db.prepare("INSERT INTO ledger_tax_residence (year, body, at) VALUES (?, ?, ?)").run(2026,
    JSON.stringify({ year: 2026, country: "ES", source: "Синтетика", review: "needs_review", includeForeign: false }), "2026-12-03T10:00:00Z");
  const bytes = capture(source.db, "2026-12-03T12:00:00.000Z", 10_000_000);

  const target = await profile(t);
  const snapshot = decode(bytes);
  const counts = preview(target.db, snapshot);
  assert.deepEqual([counts.ledger_spain_tax_suppliers, counts.ledger_spain_tax_journal, counts.ledger_tax_residence], [1, 1, 1]);
  restore(target.db, snapshot);
  const view = await target.call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(view.rows.map(row => [row.treatment, row.outputMinor, row.deductibleMinor]), [["isp", "4200", "4200"]]);
  assert.deepEqual(view.residence, { country: "ES", source: "Синтетика" });

  target.db.exec("UPDATE ledger_spain_tax_suppliers SET body=json_set(body, '$.country', 'DE')");
  assert.throws(() => capture(target.db, "2026-12-03T12:00:00.000Z", 10_000_000), /целостность/u);
});
