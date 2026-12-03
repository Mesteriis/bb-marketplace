import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { z } from "zod";
import { registerLedgerAccess } from "../../src/adapters/bb/access/index.ts";
import { sessionRefusedMessage } from "../../src/adapters/bb/access/session-refusal.ts";
import { createOwnerRpc } from "../../src/adapters/bb/composition/owner-rpc.ts";

const credential = "A".repeat(43);

async function owner(t: import("node:test").TestContext, handle: (revoke: () => void) => unknown) {
  const { bb, harness } = createFakePluginHost({ pluginId: "ledger-test" });
  t.after(() => harness.lifecycle.dispose());
  const access = registerLedgerAccess(bb, { sha256: createHash("sha256").update(credential).digest("hex"), scopes: ["registry"] });
  createOwnerRpc(bb, access).scoped("registry").rpc.register({
    "registry.apply": { input: z.strictObject({}), output: z.string() },
  }, { "registry.apply": () => handle(() => access.revokeAll()) as string });
  const response = await harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" }, body: "{}",
  });
  const { token } = await response.json() as { token: string };
  return { call: (input: object) => harness.behavior.callRpc("registry.apply", input), token };
}

test("отказ по недействительному токену до обработчика несёт признак «запрос не выполнялся»", async t => {
  let applied = 0;
  const { call } = await owner(t, () => { applied++; return "applied"; });
  await assert.rejects(call({ token: "B".repeat(43) }), { code: "forbidden", message: sessionRefusedMessage });
  assert.equal(applied, 0);
});

test("выполненное изменение не превращается в отказ, если сеанс сброшен во время обработчика", async t => {
  let applied = 0;
  const { call, token } = await owner(t, revoke => { applied++; revoke(); return "applied"; });
  assert.equal(await call({ token }), "applied");
  assert.equal(applied, 1);
  await assert.rejects(call({ token }), { code: "forbidden", message: sessionRefusedMessage });
  assert.equal(applied, 1);
});
