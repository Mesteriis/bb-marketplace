import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { migrateRegistry } from "../../src/adapters/bb/registry/migration.ts";
import { createRegistryStore } from "../../src/adapters/bb/registry/store.ts";
import type { Actor } from "../../src/core/registry/model.ts";

const owner: Actor = { id: "owner", role: "owner" };

test("журнал с конца: новые записи сверху страницами, без предела", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  migrateRegistry(db);
  const registry = createRegistryStore(db);
  for (let index = 1; index <= 1050; index++) registry.add(owner, { kind: "business", id: `b${index}`, name: `Предприниматель ${index}` });
  const first = registry.journal(owner, { newestFirst: true, limit: 3 });
  assert.deepEqual(first.items.map(entry => [entry.sequence, entry.recordId]), [[1050, "b1050"], [1049, "b1049"], [1048, "b1048"]]);
  assert.equal(first.next, 1048);
  const second = registry.journal(owner, { newestFirst: true, after: 1048, limit: 2 });
  assert.deepEqual(second.items.map(entry => entry.recordId), ["b1047", "b1046"]);
  const last = registry.journal(owner, { newestFirst: true, after: 2, limit: 100 });
  assert.deepEqual([last.items.map(entry => entry.recordId), last.next], [["b1"], null]);
  // The oldest-first order stays as it was.
  assert.deepEqual(registry.journal(owner, { limit: 2 }).items.map(entry => entry.recordId), ["b1", "b2"]);
});
