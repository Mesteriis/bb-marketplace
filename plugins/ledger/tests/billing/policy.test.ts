import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { contractPolicyFor } from "../../src/adapters/bb/billing/policy.ts";
import { createRegistryStore } from "../../src/adapters/bb/registry/store.ts";
import { migrateRegistry } from "../../src/adapters/bb/registry/migration.ts";

test("договорная политика выбирает последнюю версию на конец месяца", t => {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  const storage = bb.storage.database();
  const db = {
    exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  };
  migrateRegistry(db);
  const registry = createRegistryStore(db);
  const owner = { id: "owner", role: "owner" as const };
  registry.add(owner, { kind: "business", id: "business", name: "Тестовый бизнес" });
  registry.add(owner, { kind: "client", id: "client", businessId: "business", name: "Тестовый клиент" });
  registry.add(owner, { kind: "contract", id: "main", clientId: "client", reference: "Основной",
    conversion: { kind: "cbr_surcharge", surcharge: "2", source: "Договор, п. 4.2" } });
  registry.add(owner, { kind: "contract", id: "plain", clientId: "client", reference: "Без пересчёта",
    conversion: { kind: "none" } });
  registry.add(owner, { kind: "contract", id: "legacy", clientId: "client", reference: "Старый договор" });
  registry.add(owner, { kind: "contractVersion", id: "main-v1", contractId: "main", version: 1,
    startsOn: "2026-05-01", source: "Договор от 01.05.2026" });
  registry.add(owner, { kind: "contractVersion", id: "main-v2", contractId: "main", version: 2,
    startsOn: "2026-12-01", source: "Допсоглашение 1" });
  registry.add(owner, { kind: "contractVersion", id: "main-v3", contractId: "main", version: 3,
    startsOn: "2027-02-28", source: "Допсоглашение 2" });
  registry.add(owner, { kind: "contractVersion", id: "main-v4", contractId: "main", version: 4,
    startsOn: "2027-02-28", source: "Допсоглашение 3" });
  registry.add(owner, { kind: "contractVersion", id: "plain-v1", contractId: "plain", version: 1,
    startsOn: "2026-05-01", source: "Договор без пересчёта" });

  assert.deepEqual(contractPolicyFor(registry, owner, { contractId: "main", month: "2026-11" }), {
    contractId: "main", versionId: "main-v1", source: "Договор от 01.05.2026", eurSurcharge: "2",
    surchargeSource: "Договор, п. 4.2", issuanceChannel: "Makosh Ledger",
  });
  assert.equal(contractPolicyFor(registry, owner, { contractId: "main", month: "2026-12" })?.versionId, "main-v2");
  assert.equal(contractPolicyFor(registry, owner, { contractId: "main", month: "2027-02" })?.versionId, "main-v4");
  assert.equal(contractPolicyFor(registry, owner, { contractId: "main", month: "2026-04" }), null);
  for (const contractId of ["plain", "legacy", "missing"]) {
    assert.equal(contractPolicyFor(registry, owner, { contractId, month: "2026-11" }), null);
  }
});
