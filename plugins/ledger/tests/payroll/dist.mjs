// The built plugin reads PDFs on its own: dist/ copied to a directory whose node_modules holds only the BB plugin SDK
// (which the host provides to every plugin, as before) still reads a statement PDF; unpdf is inside dist/server.js
// and the PDF reader child is dist/server.js itself. Run after `npm run build`:
// node --test tests/payroll/dist.mjs
import "../support/no-network.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { statementPdf } from "./statement-fixture.ts";
import { encryptedPdf } from "./pdf-fixture.ts";
import { isolatePluginEnv } from "../support/plugin-env.ts";

test("собранный dist без unpdf в node_modules разбирает справку и отказывает PDF под паролем", async t => {
  const directory = await mkdtemp(join(tmpdir(), "ledger-dist-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await cp(new URL("../../dist", import.meta.url), join(directory, "dist"), { recursive: true });
  const sdk = new URL("../../node_modules/@get-bb/plugin-sdk", import.meta.url).pathname;
  await mkdir(join(directory, "node_modules", "@get-bb"), { recursive: true });
  await symlink(sdk, join(directory, "node_modules", "@get-bb", "plugin-sdk"));
  assert.deepEqual((await readdir(directory)).sort(), ["dist", "node_modules"]);
  assert.deepEqual(await readdir(join(directory, "node_modules")), ["@get-bb"]);
  t.after(isolatePluginEnv({ LEDGER_OWNER_VERIFIER_SHA256: createHash("sha256").update("A".repeat(43)).digest("hex") }));
  const { default: plugin } = await import(pathToFileURL(join(directory, "dist", "server.js")).href);
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger", dataDir: directory });
  t.after(() => harness.lifecycle.dispose());
  await plugin(bb);
  const unlocked = await harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${"A".repeat(43)}`, "content-type": "application/json" }, body: "{}" });
  const { token } = await unlocked.json();
  const rpc = (method, value) => harness.behavior.callRpc(method, { token, ...value });
  for (const row of [{ kind: "business", id: "b", name: "B" }, { kind: "client", id: "c", businessId: "b", name: "C" },
    { kind: "contract", id: "k", clientId: "c", reference: "K" }]) await rpc("registry.add", row);
  await rpc("registry.setSettlement", { clientId: "c", contractId: "k", contour: "employment", currency: "RUB", accountId: "acc" });
  const statement = { clientId: "c", contractId: "k", format: "pdf" };
  const preview = await rpc("payroll.previewImport", { ...statement, content: Buffer.from(statementPdf()).toString("base64") });
  assert.deepEqual(preview.counts, { insert: 5, same: 0, conflict: 0 });
  await assert.rejects(rpc("payroll.previewImport", { ...statement, content: Buffer.from(encryptedPdf()).toString("base64") }),
    { message: "PDF защищён паролем." });
});
