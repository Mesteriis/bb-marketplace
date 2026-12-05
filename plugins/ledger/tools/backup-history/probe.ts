// Captures a Ledger snapshot with the code of the revision this file is copied into: one synthetic business in the registry.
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
store.add({ id: "owner", role: "owner" }, { kind: "business", id: "matrix-business", name: "Учебная организация" });
const capture = snapshot.capture as (...args: unknown[]) => Uint8Array;
const bytes = capture.length >= 3 ? capture(db, "2026-12-05T10:00:00.000Z", 50_000_000) : capture(db, "2026-12-05T10:00:00.000Z");
writeFileSync(out, Buffer.from(bytes));
await harness.lifecycle.dispose();
console.log("captured", out, bytes.length);
