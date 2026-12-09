// Every Ledger build's own snapshot restores with the current code (audit 2026-12-05 № 19). The fixtures were captured with
// the code of each revision (its server, its snapshot module, one synthetic business added through its registry store):
// releases the owner ran and the intermediate builds that changed the schema. Their fingerprints are pinned here.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { decode, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { setup } from "../server/fixture.ts";

const directory = new URL("./fixtures/history/", import.meta.url);
const revisions = readdirSync(directory).filter(name => name.endsWith(".json")).map(name => name.slice(0, -5)).sort();
/** The builds the owner had installed: each must restore. */
const owned = ["0860df9e", "1e0f77c3", "26388ac6", "35be4b5a", "3e82031c", "4373601e", "4d500314", "4f6193a6", "56170d9f", "6486d111", "64effd78",
  "6a2a1d9e", "76999f94", "8efa84d1", "a16f58ec", "af0c7694", "b2e9145b", "b34c59f3", "b8f67950", "be66eb42", "c6497a09", "c721c98f", "c769efa6",
  "dc216800", "e41d610a", "ec626479", "f33851d6", "f61af7a0"];

async function profile(t: TestContext) {
  const { bb } = await setup(t);
  const storage = bb.storage.database();
  return { storage, db: { exec: (sql: string) => storage.exec(sql), prepare: (sql: string) => storage.prepare(sql) } as never };
}

test("исторические копии: все сборки владельца и промежуточные, менявшие схему, восстанавливаются текущим кодом", async t => {
  assert.equal(revisions.length, 65);
  for (const revision of owned) assert.ok(revisions.includes(revision), revision);
  for (const revision of revisions) {
    const { storage, db } = await profile(t);
    const snapshot = decode(readFileSync(new URL(`${revision}.json`, directory)));
    assert.equal(preview(db, snapshot).ledger_registry_records, 1, revision);
    await restore(db, snapshot);
    assert.deepEqual(storage.prepare("SELECT id FROM ledger_registry_records WHERE kind='business'").all().map(row => (row as { id: string }).id),
      ["matrix-business"], revision);
  }
});

test("промежуточная сборка 5a8433a9: порог escaso valor в прежнем формате с данными — отказ с причиной, профиль пуст", async t => {
  const { storage, db } = await profile(t);
  const snapshot = decode(readFileSync(new URL("5a8433a9.json", directory)));
  snapshot.tables.ledger_irpf_low_value_rules = [["2026-01-01", "{}", "2026-12-04T00:00:00.000Z"]];
  await assert.rejects(restore(db, snapshot),
    { message: "Снимок промежуточной сборки 5a8433a9: таблица ledger_irpf_low_value_rules в прежнем формате с данными — не восстанавливается." });
  assert.deepEqual(storage.prepare("SELECT count(*) AS n FROM ledger_registry_records").all(), [{ n: 0 }]);
});

// Review 1: fixtures with data in several tables — the restore by column names of intermediate builds fills every row (three
// registry records and their journal, two bank operations, a meeting event of its own older columns).
test("исторические копии с данными: каждая строка каждой таблицы восстанавливается, в том числе по именам колонок", async t => {
  const rich = new URL("./fixtures/history-rich/", import.meta.url);
  const names = readdirSync(rich).filter(name => name.endsWith(".json")).sort();
  assert.equal(names.length, 12);
  for (const name of names) {
    const { storage, db } = await profile(t);
    const snapshot = decode(readFileSync(new URL(name, rich)));
    await restore(db, snapshot);
    for (const [table, rows] of Object.entries(snapshot.tables)) {
      if (table === "ledger_owner_accounts" || table === "ledger_personal_labels") continue;
      const count = (storage.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
      assert.equal(count, rows.length, `${name} ${table}`);
    }
    // Small slice 12: the restore follows the copy's statement key into the owner's account at once (was: at the first read).
    assert.deepEqual(storage.prepare("SELECT id, origin FROM ledger_owner_accounts").all().map(row => ({ ...row as object })),
      [{ id: "matrix-account", origin: "migrated" }], name);
    // …and its two operations get their first labels (no rules in the copy: none).
    assert.deepEqual(storage.prepare("SELECT account, id, rule, owner FROM ledger_personal_labels ORDER BY id").all().map(row => ({ ...row as object })),
      [{ account: "matrix-account", id: "op-1", rule: null, owner: null }, { account: "matrix-account", id: "op-2", rule: null, owner: null }], name);
    assert.equal(snapshot.tables.ledger_registry_records.length, 3, name);
    assert.equal(snapshot.tables.ledger_bank_operations.length, 2, name);
    assert.equal(snapshot.tables.ledger_meeting_events.length, 1, name);
  }
});
