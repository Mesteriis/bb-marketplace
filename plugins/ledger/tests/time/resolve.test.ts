import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { resolveLedgerTarget } from "../../src/adapters/bb/composition/time.ts";
import { migrateRegistry } from "../../src/adapters/bb/registry/migration.ts";
import { createRegistryStore } from "../../src/adapters/bb/registry/store.ts";
import type { Actor } from "../../src/core/registry/model.ts";

test("time targets come from registry projects and contracts with a rate on the work day", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  migrateRegistry(db);
  const registry = createRegistryStore(db);
  const owner: Actor = { id: "owner", role: "owner" };
  registry.add(owner, { kind: "business", id: "office", name: "Офис" });
  registry.add(owner, { kind: "client", id: "itq", businessId: "office", name: "ITQ" });
  for (const id of ["main", "extra"]) {
    registry.add(owner, { kind: "contract", id, clientId: "itq", reference: id });
  }
  registry.add(owner, { kind: "project", id: "gold", clientId: "itq", name: "Gold", jiraInstance: "jira", jiraProjectKey: "EDGR" });
  registry.add(owner, { kind: "project", id: "be", clientId: "itq", name: "BE", jiraInstance: "jira", jiraProjectKey: "BUS" });
  registry.add(owner, { kind: "project", id: "consulting", clientId: "itq", name: "Consulting" });
  function addRate(contractId: string, projectId: string, startsOn: string) {
    registry.add(owner, {
      kind: "rate", id: `${contractId}-${projectId}`, contractId, projectId, startsOn,
      endsBefore: null, minor: "10000", currency: "EUR", unit: "hour", source: "Тестовая ставка",
    });
  }
  addRate("main", "gold", "2026-09-01");
  addRate("main", "be", "2026-05-01");
  addRate("main", "consulting", "2026-01-01");

  const resolve = resolveLedgerTarget(registry, owner);
  const day = "2026-11-10";
  const jira = { instance: "jira", issueKey: "EDGR-7" };
  assert.deepEqual(resolve({ day, jira }), [
    { projectId: "gold", contractId: "main", taskId: "EDGR-7", jira },
  ]);
  assert.deepEqual(resolve({ day: "2026-08-10", jira }), []);
  assert.deepEqual(resolve({ day, jira: { ...jira, instance: "other" } }), []);
  assert.deepEqual(resolve({ day, taskId: "UNKNOWN-1" }), []);
  assert.deepEqual(resolve({ day, jira: { ...jira, issueKey: "Созвон" }, taskId: "Созвон" }), []);
  assert.deepEqual(resolve({ day, taskId: "Созвон с клиентом" }), [
    { projectId: "consulting", contractId: "main", taskId: "Созвон с клиентом", jira: null },
  ]);
  assert.deepEqual(resolve({ day }), []);

  addRate("extra", "gold", "2026-09-01");
  registry.add(owner, {
    kind: "project", id: "alternate", clientId: "itq", name: "Alternate", jiraInstance: "other", jiraProjectKey: "EDGR",
  });
  addRate("main", "alternate", "2026-09-01");
  assert.deepEqual(resolve({ day, jira }), [
    { projectId: "gold", contractId: "extra", taskId: "EDGR-7", jira },
    { projectId: "gold", contractId: "main", taskId: "EDGR-7", jira },
  ]);
  assert.deepEqual(resolve({ day, taskId: "EDGR-7" }), [
    { projectId: "alternate", contractId: "main", taskId: "EDGR-7", jira: { instance: "other", issueKey: "EDGR-7" } },
    { projectId: "gold", contractId: "extra", taskId: "EDGR-7", jira },
    { projectId: "gold", contractId: "main", taskId: "EDGR-7", jira },
  ]);

  registry.add(owner, {
    kind: "project", id: "Z-project", clientId: "itq", name: "Z", jiraInstance: "third", jiraProjectKey: "EDGR",
  });
  registry.add(owner, { kind: "contract", id: "Z-contract", clientId: "itq", reference: "Z" });
  addRate("main", "Z-project", "2026-09-01");
  addRate("Z-contract", "gold", "2026-09-01");
  assert.deepEqual(resolve({ day, taskId: "EDGR-7" }).map(({ projectId, contractId }) => [projectId, contractId]), [
    ["Z-project", "main"],
    ["alternate", "main"],
    ["gold", "Z-contract"],
    ["gold", "extra"],
    ["gold", "main"],
  ]);
});
