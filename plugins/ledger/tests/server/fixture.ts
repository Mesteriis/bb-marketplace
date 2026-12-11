import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { TestContext } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../../server.ts";
import "../support/no-network.ts";
import { ownerWay } from "../support/owner-way.ts";
import { isolatePluginEnv, type PluginEnvName } from "../support/plugin-env.ts";

const credential = "A".repeat(43);


export async function setup(t: TestContext, dataDir?: string, configPath?: string, beforeStart?: (bb: ReturnType<typeof createFakePluginHost>["bb"]) => void,
  /** More of the plugin's environment for this stand (LEDGER_GITHUB_BACKUP…); everything else of it is cleared. */
  env: Partial<Record<PluginEnvName, string>> = {}) {
  // The plugin's own environment only (never the live plugin's from the shell), for the whole test.
  t.after(isolatePluginEnv({ LEDGER_OWNER_VERIFIER_SHA256: createHash("sha256").update(credential).digest("hex"),
    ...configPath === undefined ? {} : { LEDGER_AUTONAME_CONFIG: configPath }, ...env }));
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger", dataDir });
  t.after(() => harness.lifecycle.dispose());
  beforeStart?.(bb);
  await plugin(bb);
  const post = (path: string, value: string) => harness.behavior.fetchHttp("POST", path, {
    headers: { authorization: `Bearer ${value}`, "content-type": "application/json" }, body: "{}",
  });
  async function unlock() {
    const response = await post("/owner/unlock", credential);
    assert.equal(response.status, 200);
    return (await response.json() as { token: string }).token;
  }
  const rawRpc = harness.behavior.callRpc.bind(harness.behavior);
  // K3d-6b: a declaration that closes a period goes through its preview (`ownerWay`); `rawRpc` — the call as given.
  return { bb, harness, post, unlock, rpc: ownerWay(rawRpc), rawRpc };
}

/** A registry project (with its own synthetic business and client) for expenses saved through the server. */
export async function addProject(rpc: (method: string, input?: unknown) => Promise<unknown>, token: string, projectId: string) {
  await rpc("registry.add", { token, kind: "business", id: `${projectId}-business`, name: "Учебное дело" });
  await rpc("registry.add", { token, kind: "client", id: `${projectId}-client`, businessId: `${projectId}-business`, name: "Учебный клиент" });
  await rpc("registry.add", { token, kind: "project", id: projectId, clientId: `${projectId}-client`, name: "Учебный проект" });
}
