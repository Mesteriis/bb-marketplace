import assert from "node:assert/strict";
import { test } from "node:test";
import { registerWatchTool } from "../src/adapters/bb/pr-watch-tool.ts";
import type { PrWatcher } from "../src/adapters/bb/pr-watch-service.ts";
import type { Copy } from "../src/core/workspace.ts";

const copy = {id: "c", hostId: "h", root: "/r", identity: "i"} as Copy;
function rig(permission: "none" | "read" | "write" = "write", linked: {accountId: string; repoId: string} | null = {accountId: "acc", repoId: "7"}, rows: unknown[] = [], linkFails = false) {
  const calls: unknown[][] = [];
  let tool!: {execute(input: unknown, context: {threadId: string}): Promise<string>};
  const watcher = {
    watch: async (...args: unknown[]) => { calls.push(["watch", ...args]); return "Watching it."; },
    stop: async (...args: unknown[]) => { calls.push(["stop", ...args]); return true; },
    list: async (...args: unknown[]) => { calls.push(["list", ...args]); return rows; },
  } as unknown as PrWatcher;
  const checked: unknown[] = [];
  registerWatchTool({agents: {registerTool: (value: typeof tool) => { tool = value; }}} as never, {
    watcher, context: async threadId => { checked.push(threadId); return {copy, permission}; }, linkedTarget: async () => linked ?? undefined,
    linked: async target => { checked.push(target); if (linkFails) throw new Error("ACCOUNT_UNCONFIGURED"); return {account: {id: "acc", kind: "gitlab"} as never, repo: {path: "grp/proj"}}; },
  });
  return {run: async (input: unknown, threadId = "thr-own") => JSON.parse(await tool.execute(input, {threadId})), calls, checked};
}

test("start watches the linked repository's pull request for the calling thread only", async () => {
  const {run, calls} = rig();
  const result = await run({action: "start", number: 7});
  assert.deepEqual(result, {ok: true, text: "Watching it."});
  assert.deepEqual(calls, [["watch", "thr-own", {forge: "gitlab", accountId: "acc", repo: "grp/proj", number: 7}]]);
});

test("a thread id in the arguments is not accepted: the schema is strict", async () => {
  const {run} = rig();
  const {watchRequestSchema} = await import("../src/core/pr-watch.ts");
  assert.equal(watchRequestSchema.safeParse({action: "list", threadId: "other"}).success, false);
  assert.equal((await run({action: "list"}, "thr-a")).ok, true);
});

test("without access to the worktree nothing is read or watched", async () => {
  const {run, calls} = rig("none");
  assert.equal((await run({action: "start", number: 7})).code, "ACCESS_DENIED");
  assert.deepEqual(calls, []);
});

test("start and stop need a number, and an explicit target needs both halves", async () => {
  const {run, calls} = rig();
  assert.equal((await run({action: "start"})).code, "INVALID_INPUT");
  assert.equal((await run({action: "stop", number: 7, accountId: "acc"})).code, "INVALID_INPUT");
  assert.deepEqual(calls, []);
});

test("a copy with no linked repository and no explicit target asks to configure the account", async () => {
  const {run} = rig("write", null);
  assert.equal((await run({action: "start", number: 7})).code, "ACCOUNT_UNCONFIGURED");
});

test("a refused watch comes back as a coded failure with the reason", async () => {
  const calls: unknown[] = [];
  let tool!: {execute(input: unknown, context: {threadId: string}): Promise<string>};
  registerWatchTool({agents: {registerTool: (value: typeof tool) => { tool = value; }}} as never, {
    watcher: {watch: async () => { throw new Error("Thread other already watches gitlab:grp/proj#7."); }, stop: async () => false, list: async () => []} as unknown as PrWatcher,
    context: async () => ({copy, permission: "write"}), linkedTarget: async () => ({accountId: "acc", repoId: "7"}),
    linked: async () => ({account: {id: "acc", kind: "gitlab"} as never, repo: {path: "grp/proj"}}),
  });
  calls.push(JSON.parse(await tool.execute({action: "start", number: 7}, {threadId: "t"})));
  assert.deepEqual(calls[0], {ok: false, code: "WATCH_REFUSED", next: "The watch was refused; the detail says why. Fix that and ask again.", detail: "Thread other already watches gitlab:grp/proj#7."});
});

const row = (number: number, over: object = {}) => ({ref: {forge: "gitlab", accountId: "gone-account", repo: "grp/proj", number}, url: "https://forge.example/" + number, state: "open", ended: false,
  checks: {head: "a".repeat(40)}, mergeState: "clean", polledAt: "2026-12-05T00:00:00Z", error: null, pending: [], ...over});

test("list shows the key that stop takes", async () => {
  const {run} = rig("write", null, [row(7)]);
  const result = await run({action: "list"});
  assert.equal(result.watches[0].key, "gitlab:gone-account:grp/proj#7");
  assert.equal(result.watches[0].pullRequest, "gitlab:grp/proj#7");
});

test("a watch is stopped by its key from list even when its account or repository is gone", async () => {
  const {run, calls, checked} = rig("write", null, [row(7)], true);
  const result = await run({action: "stop", key: "GITLAB:gone-account:grp/proj#7"});
  assert.deepEqual(result, {ok: true, text: "Stopped watching gitlab:grp/proj#7."});
  assert.deepEqual(calls.filter(call => call[0] === "stop"), [["stop", "thr-own", {forge: "gitlab", accountId: "gone-account", repo: "grp/proj", number: 7}]]);
  assert.equal(checked.some(item => typeof item === "object"), false, "no account was asked for");
});

test("a watch is stopped by its number alone when it is the only one with that number", async () => {
  const {run, calls} = rig("write", null, [row(7), row(8)], true);
  assert.deepEqual(await run({action: "stop", number: 8}), {ok: true, text: "Stopped watching gitlab:grp/proj#8."});
  assert.equal(calls.filter(call => call[0] === "stop").length, 1);
});

test("a number several watches share needs the key, and a key or number nobody holds stops nothing", async () => {
  const {run, calls} = rig("write", null, [row(7), row(7, {ref: {forge: "gitea", accountId: "other", repo: "o/r", number: 7}})], true);
  assert.equal((await run({action: "stop", number: 7})).code, "INVALID_INPUT");
  assert.deepEqual(await run({action: "stop", key: "gitlab:nobody:x/y#1"}), {ok: true, text: "This thread was not watching that pull request."});
  assert.deepEqual(await run({action: "stop", number: 99}), {ok: true, text: "This thread was not watching that pull request."});
  assert.equal(calls.filter(call => call[0] === "stop").length, 0);
});

test("stop with neither a number nor a key is refused", async () => {
  const {run} = rig();
  assert.equal((await run({action: "stop"})).code, "INVALID_INPUT");
});
