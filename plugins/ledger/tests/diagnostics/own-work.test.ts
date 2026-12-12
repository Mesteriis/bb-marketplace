// The plugin's own work outside a session (the warming): marked for the length of the work only, across its awaits,
// and never inside an owner's call.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerLedgerAccess } from "../../src/adapters/bb/access/index.ts";
import { createOwnerRpc } from "../../src/adapters/bb/composition/owner-rpc.ts";

test("own work is marked while it runs, also after an await, and not before or after it", async t => {
  const { bb, harness } = createFakePluginHost({ pluginId: "ledger-test" });
  t.after(() => harness.lifecycle.dispose());
  const owner = createOwnerRpc(bb, registerLedgerAccess(bb, { sha256: createHash("sha256").update("A".repeat(43)).digest("hex"), scopes: ["archive"] }));
  assert.equal(owner.isOwnWork(), false);
  const seen = await owner.asOwner(async () => {
    const first = owner.isOwnWork();
    await new Promise(resolve => setImmediate(resolve));
    return [first, owner.isOwnWork(), owner.token()];
  });
  assert.deepEqual(seen, [true, true, undefined]);
  assert.equal(owner.isOwnWork(), false);
});
