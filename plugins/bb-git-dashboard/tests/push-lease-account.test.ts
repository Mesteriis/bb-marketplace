import assert from "node:assert/strict";
import { test } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { remoteService } from "../src/adapters/bb/remote-service.ts";

const account = {kind: "gitea" as const, id: "acc-1", label: "Home", origin: "https://git.example.org", organization: "", username: "me"};
const head = "a".repeat(40);
const lease = "b".repeat(40);
const copy = {id: "c1", hostId: "h1", root: "/work/notes", identity: "f".repeat(64)};

/** The service over an in-memory BB with a recording host: what the host is asked to do is what the owner confirmed. */
function stand() {
  const values: Record<string, unknown> = {accounts: JSON.stringify([account]), tokens: JSON.stringify({"acc-1": "fixture-token"})};
  const kv = new Map<string, unknown>();
  const hostCalls: {name: string; input: any}[] = [];
  const bb = {
    settings: {define: () => ({get: async () => ({...values}), experimental_set: async () => ({...values}), onChange: () => {}})},
    storage: {kv: {get: async (key: string) => kv.get(key), set: async (key: string, value: unknown) => { kv.set(key, structuredClone(value)); },
      delete: async (key: string) => { kv.delete(key); }, list: async (prefix = "") => [...kv.keys()].filter(key => key.startsWith(prefix))}},
    sdk: {plugins: {list: async () => ({plugins: []}), callRpc: async () => { throw new Error("no vault"); }}},
    hosts: {experimental_client: () => ({call: async (name: string, input: any) => {
      hostCalls.push({name, input});
      if (name === "git") return {ok: true, value: {root: copy.root, head, branch: "main"}};
      return {ok: true, value: {root: copy.root}};
    }})},
    onDispose: () => {},
    realtime: {publish: () => {}},
    background: {service: () => {}},
  } as unknown as BbPluginApi;
  const service = remoteService(bb, async () => copy, async () => { throw new Error("unused"); }, async () => true);
  return {service, hostCalls};
}
const gitea: typeof fetch = async input => {
  const url = String(input);
  return url.endsWith("/api/v1/user") ? Response.json({login: "me"}) : url.endsWith("/api/v1/version") ? Response.json({version: "1.25.3"})
    : Response.json([{id: 1, name: "notes", full_name: "me/notes", clone_url: "https://git.example.org/me/notes.git", permissions: {push: true}}]);
};

for (const withLease of [false, true]) {
  test(withLease ? "a push with a lease says what it replaces and sends the lease" : "a plain push carries no lease", async t => {
    t.mock.method(globalThis, "fetch", gitea);
    const {service, hostCalls} = stand();
    const listed = await service.repositories({accountId: "acc-1", page: 1, refresh: true});
    assert.ok(listed.ok);
    const repoId = listed.ok ? listed.value.items[0]!.id : "";
    const prepared = await service.prepare({accountId: "acc-1", repoId, action: {kind: "push", copyId: "c1", ...(withLease ? {lease} : {})}});
    assert.ok(prepared.ok);
    const lines = prepared.ok ? prepared.value.lines : [];
    assert.equal(lines.some(line => line.startsWith("Force with lease: replaces refs/heads/main") && line.includes(lease)), withLease);
    const outcome = await service.publish(prepared.ok ? prepared.value.id : "");
    assert.ok(outcome.ok && outcome.value.status === "completed");
    const exchange = hostCalls.find(call => call.name === "exchangeHttps");
    assert.deepEqual(exchange?.input.action, {kind: "push", expected: head, branch: "main", ...(withLease ? {lease} : {})});
  });
}
