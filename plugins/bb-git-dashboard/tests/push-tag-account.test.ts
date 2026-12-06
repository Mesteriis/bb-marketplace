import assert from "node:assert/strict";
import { test } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { remoteService } from "../src/adapters/bb/remote-service.ts";

const account = {kind: "gitea" as const, id: "acc-1", label: "Home", origin: "https://git.example.org", organization: "", username: "me"};
const head = "a".repeat(40);
const tagObject = "d".repeat(40);
const copy = {id: "c1", hostId: "h1", root: "/work/notes", identity: "f".repeat(64)};

/** The service over an in-memory BB with a recording host: what the host is asked to do is what the owner confirmed. */
function stand(present = false) {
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
      if (name === "git") return {ok: true, value: {root: copy.root, head, branch: "main", ...(input.action.kind === "tagPreview" ? {tagPreview: {name: input.action.name, object: input.action.name === "gone" ? null : tagObject, target: head, targetSubject: "s", exists: input.action.name !== "gone"}} : {})}};
      return {ok: true, value: {root: copy.root, text: present ? "TAG_PRESENT" : "TAG_PUSHED"}};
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


async function prepared(t: any, name: string, present = false) {
  t.mock.method(globalThis, "fetch", gitea);
  const made = stand(present);
  const listed = await made.service.repositories({accountId: "acc-1", page: 1, refresh: true});
  assert.ok(listed.ok);
  const repoId = listed.ok ? listed.value.items[0]!.id : "";
  return {...made, prepare: () => made.service.prepare({accountId: "acc-1", repoId, action: {kind: "pushTag", copyId: "c1", name}})};
}

test("a tag push says which object goes where, is never forced and sends exactly that object", async t => {
  const {service, hostCalls, prepare} = await prepared(t, "v1");
  const ready = await prepare();
  assert.ok(ready.ok);
  const lines = ready.ok ? ready.value.lines : [];
  assert.ok(lines.includes("refs/tags/v1 @ " + tagObject + " → origin"));
  assert.ok(lines.some(line => line.startsWith("Not forced")));
  const outcome = await service.publish(ready.ok ? ready.value.id : "");
  assert.ok(outcome.ok && outcome.value.status === "completed" && outcome.value.kind === "pushTag");
  assert.deepEqual(hostCalls.find(call => call.name === "exchangeHttps")?.input.action, {kind: "pushTag", name: "v1", expected: tagObject});
});

test("a tag the server already has is recorded as nothing sent", async t => {
  const {service, prepare} = await prepared(t, "v1", true);
  const ready = await prepare();
  const outcome = await service.publish(ready.ok ? ready.value.id : "");
  assert.ok(outcome.ok && outcome.value.summary.includes("Already on the server, nothing sent."));
});

test("a tag that does not exist is not prepared", async t => {
  const {prepare} = await prepared(t, "gone");
  const ready = await prepare();
  assert.equal(ready.ok, false);
  assert.equal(ready.ok ? "" : ready.code, "NOT_FOUND");
});
