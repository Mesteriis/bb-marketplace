// Restarting the plugin on the same host and database: what an update to this version does on the owner's BB.
import { createHash } from "node:crypto";
import plugin from "../../server.ts";
import { isolatePluginEnv } from "../support/plugin-env.ts";
import { ownerWay } from "../support/owner-way.ts";

type Harness = { behavior: { fetchHttp: Function; callRpc: Function }; lifecycle: { reload: Function } };
export async function connect(harness: Harness, bb: { storage: { database(): any } }) {
  const response = await harness.behavior.fetchHttp("POST", "/owner/unlock", { headers: { authorization: `Bearer ${"A".repeat(43)}`,
    "content-type": "application/json" }, body: "{}" });
  const { token } = await response.json() as { token: string };
  return { harness, db: bb.storage.database(),
    // K3d-6b: a declaration that closes a period goes through its preview (`ownerWay`).
    call: <T = any>(method: string, input: object = {}) => ownerWay(harness.behavior.callRpc.bind(harness.behavior) as (method: string, input?: unknown) => Promise<unknown>)(method, { token, ...input }) as Promise<T> };
}
export async function restart(harness: Harness) {
  const end = isolatePluginEnv({ LEDGER_OWNER_VERIFIER_SHA256: createHash("sha256").update("A".repeat(43)).digest("hex") });
  let next: any;
  try {
    const replaced = await harness.lifecycle.reload(async (host: any) => { next = host; await plugin(host); });
    return connect(replaced.harness, next);
  } finally {
    end();
  }
}
/** Lets the start-up work (the fixing of periods filed before) finish. */
export async function settle(db: { prepare(sql: string): { get(): unknown } }, table: string) {
  for (let i = 0; i < 100 && !db.prepare(`SELECT 1 FROM ${table}`).get(); i++) await new Promise(resolve => setImmediate(resolve));
}
