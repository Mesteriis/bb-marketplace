// A richer snapshot with the code of this revision: several registry records with their journal, bank operations, a meeting.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "./server.ts";
import * as snapshot from "./src/adapters/bb/backup/snapshot.ts";
import * as registryStore from "./src/adapters/bb/registry/store.ts";

const out = process.argv[2];
process.env.LEDGER_OWNER_VERIFIER_SHA256 = createHash("sha256").update("A".repeat(43)).digest("hex");
delete process.env.LEDGER_AUTONAME_CONFIG;
const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
await plugin(bb);
const storage = bb.storage.database();
const db = { exec: (sql: string) => storage.exec(sql), prepare: (sql: string) => storage.prepare(sql) };
const store = registryStore.createRegistryStore(db as never) as { add(actor: unknown, input: unknown): unknown };
const owner = { id: "owner", role: "owner" };
store.add(owner, { kind: "business", id: "matrix-business", name: "Учебная организация" });
store.add(owner, { kind: "client", id: "matrix-client", businessId: "matrix-business", name: "Учебный клиент" });
store.add(owner, { kind: "project", id: "matrix-project", clientId: "matrix-client", name: "Учебный проект" });
const values: Record<string, unknown> = { account: "matrix-account", date: "2026-11-01", minor: "-1000", currency: "EUR", description: "Синтетика",
  key: "matrix-event", series: "s", title: "Учебная встреча", starts_at: 1764000000, ends_at: 1764003600, meeting_id: null, seen_at: 1764000000,
  removed: 0, kept: 0, feeds: 1, misses: 0 };
function put(table: string, rows: Record<string, unknown>[]) {
  const columns = storage.prepare("SELECT name FROM pragma_table_info(?)").all(table).map((row: any) => String(row.name));
  if (!columns.length) return 0;
  let added = 0;
  for (const row of rows) {
    const own = { ...values, ...row };
    try {
      storage.prepare(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`).run(...columns.map(name => own[name] ?? null));
      added++;
    } catch { /* a column this revision requires otherwise: the table stays empty */ }
  }
  return added;
}
const counts = { bank: put("ledger_bank_operations", [{ id: "op-1" }, { id: "op-2", minor: "2500" }]), meetings: put("ledger_meeting_events", [{}]) };
const capture = snapshot.capture as (...args: unknown[]) => Uint8Array;
const bytes = capture.length >= 3 ? capture(db, "2026-12-05T10:00:00.000Z", 50_000_000) : capture(db, "2026-12-05T10:00:00.000Z");
writeFileSync(out, Buffer.from(bytes));
await harness.lifecycle.dispose();
console.log("captured", out, JSON.stringify(counts));
