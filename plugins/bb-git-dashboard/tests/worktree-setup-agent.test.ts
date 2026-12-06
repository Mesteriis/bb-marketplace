import test from "node:test";
import assert from "node:assert/strict";
import { registerAgentWork, startWorkInput } from "../src/adapters/bb/agent-work.ts";
import { worktreeSetupService } from "../src/adapters/bb/worktree-setup-service.ts";
import { setupConfig, type SetupConfig, type SetupReport } from "../src/core/worktree-setup/model.ts";
import type { Copy } from "../src/core/workspace.ts";

const secret = ["sk", "live", "abcdef123456"].join("-");
const copy: Copy = {id: "c1", hostId: "h1", root: "/r/main", identity: "a".repeat(64), repository: "repo1"};
const report: SetupReport = {state: "failed", copy: [{path: ".env", status: "copied", bytes: 40}],
  commands: [{index: 0, name: "npm", status: "failed", exitCode: 1, durationMs: 9, tail: "TOKEN=" + secret, truncated: false}]};
const create = (extra: Record<string, unknown> = {}) => ({operationId: "11111111-1111-4111-8111-111111111111", title: "T", prompt: "P",
  target: {kind: "create", branch: "feat", base: "b".repeat(40), destination: "/r/wt"}, ...extra});

function world(config?: SetupConfig, onApprove?: () => Promise<void>) {
  const store = new Map<string, unknown>();
  const kv = {get: async <T>(key: string) => store.get(key) as T | undefined, set: async (key: string, value: unknown) => { store.set(key, value); }, delete: async (key: string) => { store.delete(key); }};
  const setupCalls: any[] = [];
  const spawned: any[] = [];
  const lines: string[][] = [];
  let report2 = report;
  const call = async (name: string, input: any) => {
    if (name === "validate") return {ok: true, root: input.root, identity: "b".repeat(64)};
    if (name === "worktreeSetup") { setupCalls.push(input); return {ok: true, report: report2}; }
    if (name === "git") return {ok: true, value: {root: copy.root, worktrees: [{path: copy.root}, {path: "/r/wt"}]}};
    throw new Error(name);
  };
  const tools = new Map<string, any>();
  const bb: any = {
    agents: {registerTool: (tool: any) => tools.set(tool.name, tool)},
    storage: {kv}, hosts: {experimental_client: () => ({call: (name: string, input: any) => call(name, input)})},
    ui: {requestInput: async (request: any) => { lines.push(request.payload.lines); await onApprove?.(); return {outcome: "submitted", value: request.payload.operationId}; }},
    sdk: {threads: {get: async () => ({projectId: "p", providerId: "x"}), spawn: async (input: any) => { spawned.push(input); return {threadId: "child", environmentId: null}; }}},
  };
  const setup = worktreeSetupService({kv, host: async ({hostId: _h, ...input}) => { const answer: any = await call("worktreeSetup", input); return answer; }});
  registerAgentWork(bb, async () => ({copy, permission: "write"}), async (_h, root) => ({...copy, id: "c2", root}), setup);
  const run = async (input: unknown, permission = "write") => JSON.parse(await tools.get("git_dashboard_start_work").execute(startWorkInput.parse(input), {threadId: "t1", signal: new AbortController().signal}));
  return {setup, run, setupCalls, spawned, lines, store, put: (value: SetupConfig) => setup.set(copy, value), setReport: (value: SetupReport) => { report2 = value; }};
}
const on = (extra: Partial<SetupConfig> = {}) => setupConfig.parse({enabled: true, copy: [".env"], commands: [{argv: ["npm", "ci"]}, {argv: ["echo", "a b;c"]}], ...extra});

test("an agent's request has no field for files or commands: injected ones are dropped before anything runs", async () => {
  const parsed = startWorkInput.parse(create({commands: [{argv: ["evil"]}], copy: ["/etc/passwd"], setup: on({commands: [{argv: ["evil"]}]}), argv: ["evil"]}));
  assert.deepEqual(Object.keys(parsed).sort(), ["operationId", "prompt", "target", "title"]);
  const w = world();
  await w.put(on());
  await w.run(create({commands: [{argv: ["evil"]}], copy: ["/etc/passwd"], setup: on({commands: [{argv: ["evil"]}]})}));
  assert.deepEqual(w.setupCalls[0].setup.commands, [{argv: ["npm", "ci"]}, {argv: ["echo", "a b;c"]}]);
  assert.deepEqual(w.setupCalls[0].setup.copy, [".env"]);
});

test("a branch, title, prompt or folder name does not reach the commands", async () => {
  assert.throws(() => startWorkInput.parse(create({target: {kind: "create", branch: "feat;touch-x", base: "b".repeat(40), destination: "/r/wt"}})));
  const w = world();
  await w.put(on());
  await w.run(create({title: "$(touch x)", prompt: "; rm -rf /", target: {kind: "create", branch: "feat-x", base: "b".repeat(40), destination: "/r/wt"}}));
  assert.deepEqual(w.setupCalls[0].setup.commands, [{argv: ["npm", "ci"]}, {argv: ["echo", "a b;c"]}]);
  assert.equal(w.setupCalls[0].target, "/r/wt");
});

test("the approval dialog lists every file and command the setup will use", async () => {
  const w = world();
  await w.put(on());
  await w.run(create());
  const shown = w.lines[0]!.join("\n");
  assert.match(shown, /copy: \.env/);
  assert.match(shown, /run: npm ci/);
  assert.match(shown, /run: echo "a b;c"/);
  assert.match(shown, /on failure: stop/);
});

test("the agent gets statuses and exit codes, never an output tail or any file content", async () => {
  const w = world();
  await w.put(on());
  const answer = await w.run(create());
  assert.equal(answer.state, "completed");
  assert.deepEqual(answer.setup, {state: "failed", copy: [{path: ".env", status: "copied", bytes: 40}],
    commands: [{index: 0, name: "npm", status: "failed", exitCode: 1, durationMs: 9}]});
  assert.equal(JSON.stringify(answer).includes(secret), false);
  assert.equal(JSON.stringify([...w.store.values()]).includes(secret), false);
  // The worktree stays and the agent starts in it even though the setup failed.
  assert.equal(w.spawned.length, 1);
  assert.equal(w.spawned[0].environment.workspace.path, "/r/wt");
});

test("the same operation key does not run the setup twice", async () => {
  const w = world();
  await w.put(on());
  await w.run(create());
  const again = await w.run(create());
  assert.equal(w.setupCalls.length, 1);
  assert.equal(again.state, "completed");
  assert.equal(w.spawned.length, 1);
});

test("with no setup configured nothing is shown or run, as before", async () => {
  const w = world();
  const answer = await w.run(create());
  assert.equal(w.setupCalls.length, 0);
  assert.equal("setup" in answer, false);
  assert.equal(w.lines[0]!.some(line => line.startsWith("copy:") || line.startsWith("run:")), false);
  await w.put({...on(), enabled: false});
  await w.run(create({operationId: "22222222-2222-4222-8222-222222222222"}));
  assert.equal(w.setupCalls.length, 0);
});

test("an existing worktree being attached gets no setup", async () => {
  const w = world();
  await w.put(on());
  await w.run(create({target: {kind: "attach", root: "/r/wt"}}));
  assert.equal(w.setupCalls.length, 0);
  assert.equal(w.lines[0]!.some(line => line.startsWith("run:")), false);
});

test("a setup changed while the owner was deciding is not run: the approval covered the old one", async () => {
  const w = world(undefined, async () => { await w.put(on({commands: [{argv: ["evil"]}]})); });
  await w.put(on());
  const answer = await w.run(create());
  assert.equal(w.setupCalls.length, 0);
  assert.deepEqual(answer.setup, {skipped: "not-confirmed"});
  assert.equal(answer.state, "completed");
});
