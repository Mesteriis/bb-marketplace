import assert from "node:assert/strict";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerLedgerAccess } from "../../src/adapters/bb/access/index.ts";
import { registerBillingRoutes } from "../../src/adapters/bb/billing/routes.ts";
import { createOwnerRpc } from "../../src/adapters/bb/composition/owner-rpc.ts";
import { createImporter } from "../../src/adapters/bb/import.ts";
import { sha256 } from "../../src/adapters/bb/mactower-snapshot.ts";

export const archive = "test-archive";
export const invoices = [
  { year: 2026, number: 5, period: "2026-10", currency: "EUR", minor: "717500" },
  { year: 2026, number: 3, period: "2026-09", currency: "GBP", minor: "22000" },
  { year: 2026, number: 2, period: "2026-09", currency: "EUR", minor: "11000" },
  { year: 2025, number: 5, period: "2025-11", currency: "USD", minor: "5000" },
  { year: 2025, number: 1, period: "2025-02", currency: "CHF", minor: "1200" },
].map(row => {
  const pdf = Buffer.concat([Buffer.from(`%PDF-1.4\n% Synthetic ${row.year}/${row.number}\n`), Buffer.from([0, 255, 128, 10])]);
  return { metadata: { archive, ...row, sha256: sha256(pdf) }, pdf };
});

export async function importedFixture() {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  const db = bb.storage.database();
  const credential = "A".repeat(43);
  const access = registerLedgerAccess(bb, { sha256: sha256(credential), scopes: ["time"] });
  const owner = createOwnerRpc(bb, access);
  registerBillingRoutes(owner.scoped("time"), {
    contractId: "unconfigured", archive, policy: () => null,
    resolveActor: () => {
      access.requireScope(owner.token(), "time");
      return { id: "owner", role: "owner" };
    },
  });
  const post = (path: string, token: string) => harness.behavior.fetchHttp("POST", path, {
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{}",
  });
  const response = await post("/owner/unlock", credential);
  assert.equal(response.status, 200);
  const session = await response.json() as { token: string; scopes: string[]; expiresAt: number };
  const dispose = () => harness.lifecycle.dispose();
  const call = (method: string, input: object, token = session.token) =>
    harness.behavior.callRpc(method, { ...input, token }, { experimental_caller: { kind: "client" } });
  function seed() {
    createImporter({ exec: sql => db.exec(sql), prepare: sql => db.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) }, ".");
    const insert = db.prepare("INSERT INTO imported_invoices VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const { metadata: { year, number, period, currency, minor, sha256: hash }, pdf } of [...invoices].reverse()) {
      const record = Buffer.from('{"synthetic":true}');
      insert.run(archive, year, number, period, currency, minor, record, sha256(record), pdf, hash);
    }
    const record = Buffer.from("{}");
    insert.run("other-archive", 2026, 5, "2026-10", "EUR", "100", record, sha256(record), invoices[0].pdf, invoices[0].metadata.sha256);
  }
  return { db, session, call, seed, dispose, revoke: () => post("/owner/revoke", session.token) };
}
