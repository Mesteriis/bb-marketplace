import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { createReconciliation } from "../../src/adapters/bb/reconciliation/service.ts";
import { migrateRegistry } from "../../src/adapters/bb/registry/migration.ts";
import { createRegistryStore } from "../../src/adapters/bb/registry/store.ts";
import type { Actor, Settlement } from "../../src/core/registry/model.ts";

const owner: Actor = { id: "owner", role: "owner" };
const first: Settlement = {
  clientId: "first", contractId: "job", accountId: "job-bank", contour: "employment", currency: "EUR",
};
const second: Settlement = {
  clientId: "second", contractId: "services", accountId: "services-bank", contour: "autonomo", currency: "EUR",
};

function setup(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  migrateRegistry(db);
  const registry = createRegistryStore(db);
  const bank = createReconciliation(db);
  registry.add(owner, { kind: "business", id: "office", name: "Офис" });
  for (const { clientId, contractId } of [first, second]) {
    registry.add(owner, { kind: "client", id: clientId, businessId: "office", name: clientId });
    registry.add(owner, { kind: "contract", id: contractId, clientId, reference: contractId });
  }
  function importStatement(account: string) {
    const csv = "id,date,amount,currency,description\nreference,2026-10-12,59.50,EUR,Fixture";
    bank.applyImport(account, csv, bank.previewImport(account, csv).token);
  }
  return { registry, importStatement, bank };
}

test("свободный счёт с операциями сохраняет клиента и контур из журнала", t => {
  const { registry, importStatement, bank } = setup(t);
  registry.setSettlement(owner, first);
  registry.setSettlement(owner, second);
  importStatement("job-bank");
  registry.setSettlement(owner, { ...first, accountId: "replacement" });
  assert.equal(registry.settlementByAccount(owner, { accountId: "job-bank" }), null);

  assert.throws(() => registry.setSettlement(owner, { ...second, accountId: "job-bank", contour: "employment" }),
    { code: "conflict" });
  assert.throws(() => registry.setSettlement(owner, { ...first, contour: "autonomo" }), { code: "conflict" });
  assert.deepEqual(registry.settlementForContract(owner, second), second);
  assert.deepEqual(registry.settlementForContract(owner, first), { ...first, accountId: "replacement" });
  assert.equal(registry.journal(owner, {}).items.filter(entry => entry.action === "setSettlement").length, 3);
  assert.deepEqual(bank.unmatched("job-bank").map(row => row.id), ["reference"]);
  assert.deepEqual(registry.setSettlement(owner, first), first);
});

test("действующий счёт с операциями нельзя перевести на другой контур", t => {
  const { registry, importStatement } = setup(t);
  registry.setSettlement(owner, first);
  importStatement("job-bank");
  assert.throws(() => registry.setSettlement(owner, { ...first, contour: "autonomo" }), { code: "conflict" });
  assert.deepEqual(registry.settlementByAccount(owner, { accountId: "job-bank" }), first);
  assert.deepEqual(registry.setSettlement(owner, first), first);
  assert.equal(registry.journal(owner, {}).items.filter(entry => entry.action === "setSettlement").length, 1);
});

test("счёт с операциями из старого профиля без истории привязки нельзя назначить клиенту", t => {
  const { registry, importStatement } = setup(t);
  importStatement("job-bank");
  assert.throws(() => registry.setSettlement(owner, first), { code: "conflict" });
  assert.equal(registry.settlementByAccount(owner, { accountId: "job-bank" }), null);
});

test("свободный счёт без операций можно передать другому клиенту", t => {
  const { registry } = setup(t);
  registry.setSettlement(owner, first);
  registry.setSettlement(owner, { ...first, accountId: "replacement" });
  const changed: Settlement = { ...second, accountId: "job-bank" };
  assert.deepEqual(registry.setSettlement(owner, changed), changed);
  assert.deepEqual(registry.settlementByAccount(owner, { accountId: "job-bank" }), changed);
});

test("смена валюты счёта с операциями сохраняет исходную привязку и историю", t => {
  const { registry, importStatement, bank } = setup(t);
  registry.setSettlement(owner, first);
  importStatement("job-bank");
  assert.throws(() => registry.setSettlement(owner, { ...first, currency: "RUB" }), { code: "conflict" });
  assert.deepEqual(registry.settlementForContract(owner, first), first);
  assert.deepEqual(bank.unmatched("job-bank", first).map(row => [row.id, row.currency]), [["reference", "EUR"]]);
});

test("освобождённый счёт с операциями нельзя перенести между договорами одного клиента", t => {
  const { registry, importStatement } = setup(t);
  registry.add(owner, { kind: "contract", id: "another-job", clientId: first.clientId, reference: "T-2" });
  registry.setSettlement(owner, first);
  importStatement("job-bank");
  registry.setSettlement(owner, { ...first, accountId: "replacement" });
  assert.throws(() => registry.setSettlement(owner, { ...first, contractId: "another-job" }), { code: "conflict" });
  assert.equal(registry.settlementByAccount(owner, { accountId: "job-bank" }), null);
});
