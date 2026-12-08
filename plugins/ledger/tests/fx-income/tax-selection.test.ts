// FX income, slice 2b: the AEAT payments of the autónomo are matched on their business account. Two contracts of the
// autónomo sharing that one EUR account (one in EUR, one in USD) leave it as unambiguous as one contract; two contracts on
// two different accounts stay ambiguous as before. Literals; synthetic data.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { accountingContext } from "../../src/adapters/bb/reconciliation/accounting.ts";
import { migrateRegistry } from "../../src/adapters/bb/registry/migration.ts";
import { createRegistryStore } from "../../src/adapters/bb/registry/store.ts";
import type { Actor } from "../../src/core/registry/model.ts";

const owner: Actor = { id: "owner", role: "owner" };

function setup(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  migrateRegistry(db);
  const registry = createRegistryStore(db);
  registry.add(owner, { kind: "business", id: "biz", name: "Synthetic Autónomo" });
  for (const id of ["acme", "devco"]) {
    registry.add(owner, { kind: "client", id, businessId: "biz", name: id });
    registry.add(owner, { kind: "contract", id, clientId: id, reference: id });
  }
  return { registry, accounting: accountingContext(db as never, registry, owner) };
}
const acme = { clientId: "acme", contractId: "acme", contour: "autonomo", currency: "EUR", accountId: "bbva" } as const;

test("Два договора autónomo на одном счёте в EUR — плательщик однозначен: счёт договора в EUR", t => {
  const { registry, accounting } = setup(t);
  registry.setSettlement(owner, acme);
  registry.setSettlement(owner, { clientId: "devco", contractId: "devco", contour: "autonomo", currency: "USD", accountId: "bbva" });
  assert.deepEqual(accounting.taxSelection("biz"), acme);
  assert.deepEqual(accounting.taxSelection("biz", "devco"), acme);
  assert.deepEqual(accounting.onAccount("bbva").map(row => row.contractId), ["acme", "devco"]);
  assert.equal(accounting.byAccount("bbva"), null);
});

test("Два договора autónomo на разных счетах — как прежде, неоднозначно", t => {
  const { registry, accounting } = setup(t);
  registry.setSettlement(owner, acme);
  registry.setSettlement(owner, { clientId: "devco", contractId: "devco", contour: "autonomo", currency: "EUR", accountId: "other" });
  assert.equal(accounting.taxSelection("biz"), undefined);
});
