import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { TestContext } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../../server.ts";

const credential = "A".repeat(43);

export async function setup(t: TestContext, dataDir?: string, configPath?: string, beforeStart?: (bb: ReturnType<typeof createFakePluginHost>["bb"]) => void) {
  const previous = process.env.LEDGER_OWNER_VERIFIER_SHA256;
  const config = process.env.LEDGER_AUTONAME_CONFIG;
  if (configPath === undefined) delete process.env.LEDGER_AUTONAME_CONFIG;
  else process.env.LEDGER_AUTONAME_CONFIG = configPath;
  process.env.LEDGER_OWNER_VERIFIER_SHA256 = createHash("sha256").update(credential).digest("hex");
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger", dataDir });
  t.after(() => harness.lifecycle.dispose());
  try {
    beforeStart?.(bb);
    await plugin(bb);
  } finally {
    if (config === undefined) delete process.env.LEDGER_AUTONAME_CONFIG;
    else process.env.LEDGER_AUTONAME_CONFIG = config;
    if (previous === undefined) delete process.env.LEDGER_OWNER_VERIFIER_SHA256;
    else process.env.LEDGER_OWNER_VERIFIER_SHA256 = previous;
  }
  const post = (path: string, value: string) => harness.behavior.fetchHttp("POST", path, {
    headers: { authorization: `Bearer ${value}`, "content-type": "application/json" }, body: "{}",
  });
  async function unlock() {
    const response = await post("/owner/unlock", credential);
    assert.equal(response.status, 200);
    return (await response.json() as { token: string }).token;
  }
  return { bb, harness, post, unlock, rpc: harness.behavior.callRpc.bind(harness.behavior) };
}

/** A registry project (with its own synthetic business and client) for expenses saved through the server. */
export async function addProject(rpc: (method: string, input?: unknown) => Promise<unknown>, token: string, projectId: string) {
  await rpc("registry.add", { token, kind: "business", id: `${projectId}-business`, name: "Учебное дело" });
  await rpc("registry.add", { token, kind: "client", id: `${projectId}-client`, businessId: `${projectId}-business`, name: "Учебный клиент" });
  await rpc("registry.add", { token, kind: "project", id: projectId, clientId: `${projectId}-client`, name: "Учебный проект" });
}
