import test from "node:test";
import assert from "node:assert/strict";
import { registerAgentWork, startWorkInput } from "../src/adapters/bb/agent-work.ts";
import { worktreeSetupService } from "../src/adapters/bb/worktree-setup-service.ts";
import { setupConfig, type SetupConfig } from "../src/core/worktree-setup/model.ts";
import type { Copy } from "../src/core/workspace.ts";

const copy: Copy = {id: "c1", hostId: "h1", root: "/r/main", identity: "a".repeat(64), repository: "repo1"};
const create = (extra: Record<string, unknown> = {}) => ({operationId: "11111111-1111-4111-8111-111111111111", title: "T", prompt: "P",
  target: {kind: "create", branch: "feat", base: "b".repeat(40), destination: "/r/wt"}, ...extra});
const attach = (extra: Record<string, unknown> = {}) => ({...create(extra), target: {kind: "attach", root: "/r/wt"}});

function world() {
  const store = new Map<string, unknown>();
  const kv = {get: async <T>(key: string) => store.get(key) as T | undefined, set: async (key: string, value: unknown) => { store.set(key, value); }, delete: async (key: string) => { store.delete(key); }};
  const hostCalls: {name: string; input: any}[] = [];
  const spawned: any[] = [];
  const lines: string[][] = [];
  const call = async (name: string, input: any) => {
    hostCalls.push({name, input});
    if (name === "validate") return {ok: true, root: input.root, identity: "b".repeat(64)};
    if (name === "git") return {ok: true, value: {root: copy.root, worktrees: [{path: copy.root}, {path: "/r/wt"}]}};
    throw new Error("unexpected host call " + name);
  };
  const tools = new Map<string, any>();
  const bb: any = {
    agents: {registerTool: (tool: any) => tools.set(tool.name, tool)},
    storage: {kv}, hosts: {experimental_client: () => ({call: (name: string, input: any) => call(name, input)})},
    ui: {requestInput: async (request: any) => { lines.push(request.payload.lines); return {outcome: "submitted", value: request.payload.operationId}; }},
    sdk: {threads: {get: async () => ({projectId: "p", providerId: "x"}), spawn: async (input: any) => { spawned.push(input); return {threadId: "child", environmentId: null}; }}},
  };
  // The owner has a setup switched on and confirmed: the agent's path must still never run it.
  const owner = worktreeSetupService({kv, host: async () => { throw new Error("the host's setup was called"); }});
  registerAgentWork(bb, async () => ({copy, permission: "write"}), async (_h, root) => ({...copy, id: "c2", root}));
  const run = async (input: unknown) => JSON.parse(await tools.get("git_dashboard_start_work").execute(startWorkInput.parse(input), {threadId: "t1", signal: new AbortController().signal}));
  const configure = async (value: SetupConfig) => { await owner.set(copy, value); return (await owner.get(copy)).hash; };
  return {run, hostCalls, spawned, lines, store, configure, tool: () => tools.get("git_dashboard_start_work")};
}
const on = setupConfig.parse({enabled: true, copy: [".env"], commands: [{argv: ["./scripts/setup.sh"]}, {argv: ["npm", "ci"]}]});
const hostNames = (w: ReturnType<typeof world>) => w.hostCalls.map(entry => entry.name);

test("an agent's create runs no setup and copies nothing, even with the owner's setup on and confirmed", async () => {
  const w = world();
  const hash = await w.configure(on);
  w.store.set("worktree-setup-ack/h1/repo1", hash);
  const answer = await w.run(create());
  assert.equal(answer.state, "completed");
  assert.equal(answer.setup, "NOT_RUN_FROM_AGENT");
  assert.equal(hostNames(w).includes("worktreeSetup" as never), false);
  assert.deepEqual([...new Set(hostNames(w))].sort(), ["git", "validate"]);
  assert.equal(w.spawned.length, 1);
});

test("an agent attaching an existing worktree runs no setup either", async () => {
  const w = world();
  await w.configure(on);
  const answer = await w.run(attach());
  assert.equal(answer.state, "completed");
  assert.equal(answer.setup, "NOT_RUN_FROM_AGENT");
  assert.deepEqual([...new Set(hostNames(w))].sort(), ["git", "validate"]);
});

test("the approval dialog says nothing of a setup, and the answer lists no file or command", async () => {
  const w = world();
  await w.configure(on);
  const answer = await w.run(create());
  const shown = w.lines[0]!.join("\n");
  assert.equal(/copy:|run:|setup\.sh|npm ci|\.env|on failure/.test(shown), false);
  assert.equal(/setup\.sh|npm ci|\.env/.test(JSON.stringify(answer)), false);
});

test("an agent's request has no field for files or commands: injected ones are dropped and nothing runs", async () => {
  const parsed = startWorkInput.parse(create({commands: [{argv: ["evil"]}], copy: ["/etc/passwd"], setup: on, argv: ["evil"]}));
  assert.deepEqual(Object.keys(parsed).sort(), ["operationId", "prompt", "target", "title"]);
  const w = world();
  await w.configure(on);
  await w.run(create({commands: [{argv: ["evil"]}], copy: ["/etc/passwd"], setup: on}));
  assert.equal(hostNames(w).includes("worktreeSetup" as never), false);
});

test("the same operation key neither creates nor answers differently the second time", async () => {
  const w = world();
  await w.configure(on);
  await w.run(create());
  const again = await w.run(create());
  assert.equal(again.state, "completed");
  assert.equal(again.setup, "NOT_RUN_FROM_AGENT");
  assert.equal(w.spawned.length, 1);
});
