// The snapshot layout of this revision: its digest and the columns of every table it carries.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "./server.ts";

const [snapshotFile, out] = process.argv.slice(2);
process.env.LEDGER_OWNER_VERIFIER_SHA256 = createHash("sha256").update("A".repeat(43)).digest("hex");
const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
await plugin(bb);
const storage = bb.storage.database();
const snap = JSON.parse(readFileSync(snapshotFile, "utf8")) as { schema: string; tables: Record<string, unknown[][]> };
const tables = Object.keys(snap.tables).map(name => [name, storage.prepare("SELECT name FROM pragma_table_xinfo(?, 'main') ORDER BY cid").all(name).map(row => String((row as { name: unknown }).name))]);
writeFileSync(out, JSON.stringify({ digest: snap.schema, tables }));
await harness.lifecycle.dispose();
