import test from "node:test";
import assert from "node:assert/strict";
import { setupForNewWorktree, setupHandlers, setupHash, withSetup, worktreeSetupService, type SetupHostCall } from "../src/adapters/bb/worktree-setup-service.ts";
import { setupConfig, type SetupConfig, type SetupReport } from "../src/core/worktree-setup/model.ts";
import { agentAllows } from "../src/core/agent-policy.ts";
import { gitAction, type GitAction } from "../src/core/git.ts";
import type { Copy } from "../src/core/workspace.ts";

const copy = (repository: string): Copy => ({id: "c" + repository, hostId: "h1", root: "/r/" + repository, identity: "a".repeat(64), repository});
const owner = {experimental_caller: {kind: "client"}};
const agent = {experimental_caller: {kind: "agent"}};
const done: SetupReport = {state: "done", copy: [], commands: [{index: 0, name: "npm", status: "ok", exitCode: 0, durationMs: 1, tail: "t", truncated: false}]};

function harness(report: SetupReport = done) {
  const store = new Map<string, unknown>();
  const kv = {get: async <T>(key: string) => store.get(key) as T | undefined, set: async (key: string, value: unknown) => { store.set(key, value); }};
  const calls: Parameters<SetupHostCall>[0][] = [];
  const host: SetupHostCall = async input => { calls.push(input); return {ok: true, report}; };
  const service = worktreeSetupService({kv, host});
  const on = (extra: Partial<SetupConfig> = {}) => setupConfig.parse({enabled: true, copy: [".env"], commands: [{argv: ["npm", "ci"]}], ...extra});
  return {service, calls, store, on, host, kv};
}
const target = "/r/wt";

test("nothing is configured by default: nothing runs and nothing is asked", async () => {
  const h = harness();
  const got = await h.service.get(copy("a"));
  assert.deepEqual(got, {setup: {enabled: false, copy: [], commands: [], onFailure: "stop"}, hash: setupHash(got.setup), acknowledged: false});
  assert.deepEqual(await h.service.run(copy("a"), target, {}), {kind: "none"});
  assert.equal(h.calls.length, 0);
});

test("enabled but empty, or filled but disabled, runs nothing", async () => {
  const h = harness();
  await h.service.set(copy("a"), h.on({copy: [], commands: []}));
  assert.deepEqual(await h.service.run(copy("a"), target, {}), {kind: "none"});
  await h.service.set(copy("a"), {...h.on(), enabled: false});
  assert.deepEqual(await h.service.run(copy("a"), target, {}), {kind: "none"});
  assert.equal(h.calls.length, 0);
});

test("the first run needs the owner's confirmation of this exact setup; it is remembered by the hash", async () => {
  const h = harness();
  await h.service.set(copy("a"), h.on());
  const first = await h.service.run(copy("a"), target, {});
  assert.equal(first.kind, "not-confirmed");
  assert.equal(h.calls.length, 0);
  const hash = (await h.service.get(copy("a"))).hash;
  const ran = await h.service.run(copy("a"), target, {confirmed: hash});
  assert.deepEqual(ran, {kind: "ran", report: done});
  assert.equal(h.calls.length, 1);
  // Remembered: the next creation needs no new confirmation.
  assert.equal((await h.service.run(copy("a"), target, {})).kind, "ran");
  assert.equal((await h.service.get(copy("a"))).acknowledged, true);
});

test("changing any part of the setup asks again; so does a confirmation of an older version", async () => {
  const h = harness();
  await h.service.set(copy("a"), h.on());
  const old = (await h.service.get(copy("a"))).hash;
  await h.service.run(copy("a"), target, {confirmed: old});
  for (const change of [{copy: [".env", "x"]}, {commands: [{argv: ["npm", "ci", "--ignore-scripts"]}]}, {commands: [{argv: ["npm", "ci"], timeoutMs: 1000}]}, {onFailure: "continue" as const}]) {
    await h.service.set(copy("a"), h.on(change));
    const now = await h.service.run(copy("a"), target, {});
    assert.equal(now.kind, "not-confirmed", JSON.stringify(change));
    // The owner's dialog showed the OLD setup: it confirms nothing about the new one.
    assert.equal((await h.service.run(copy("a"), target, {confirmed: old})).kind, "not-confirmed", JSON.stringify(change));
  }
  assert.equal(h.calls.length, 1);
});

test("the setting and its confirmation belong to one repository", async () => {
  const h = harness();
  await h.service.set(copy("a"), h.on());
  const hash = (await h.service.get(copy("a"))).hash;
  await h.service.run(copy("a"), target, {confirmed: hash});
  assert.deepEqual((await h.service.get(copy("b"))).setup.enabled, false);
  assert.deepEqual(await h.service.run(copy("b"), target, {}), {kind: "none"});
  await h.service.set(copy("b"), h.on());
  assert.equal((await h.service.run(copy("b"), target, {})).kind, "not-confirmed");
});

test("the host gets the stored setting and nothing else: the caller cannot hand in commands", async () => {
  const h = harness();
  await h.service.set(copy("a"), h.on());
  const hash = (await h.service.get(copy("a"))).hash;
  // @ts-expect-error a caller has no place to put a setting
  await h.service.run(copy("a"), target, {confirmed: hash, setup: {enabled: true, copy: [], commands: [{argv: ["evil"]}], onFailure: "stop"}, commands: [{argv: ["evil"]}]});
  assert.deepEqual(h.calls[0]!.setup.commands, [{argv: ["npm", "ci"]}]);
  assert.equal(h.calls[0]!.target, target);
  assert.equal(h.calls[0]!.root, "/r/a");
});

test("a setting that does not parse is refused whole and nothing is stored", async () => {
  const h = harness();
  await assert.rejects(h.service.set(copy("a"), {enabled: true, copy: ["../x"], commands: [], onFailure: "stop"} as SetupConfig), /INVALID_INPUT/);
  await assert.rejects(h.service.set(copy("a"), {enabled: true, copy: [], commands: [{argv: ["/bin/sh", "-c", "id"]}], onFailure: "stop"} as SetupConfig), /INVALID_INPUT/);
  assert.equal(h.store.size, 0);
});

test("a stored setting that was tampered with is not run", async () => {
  const h = harness();
  h.store.set("worktree-setup/h1/a", {enabled: true, copy: [], commands: [{argv: ["/bin/sh", "-c", "id"]}], onFailure: "stop"});
  const got = await h.service.get(copy("a"));
  assert.equal(got.setup.enabled, false);
  assert.deepEqual(await h.service.run(copy("a"), target, {confirmed: got.hash}), {kind: "none"});
  assert.equal(h.calls.length, 0);
});

test("a host failure is reported as an error with a code, never thrown into the creation", async () => {
  const h = harness();
  await h.service.set(copy("a"), h.on());
  const hash = (await h.service.get(copy("a"))).hash;
  const failing = worktreeSetupService({kv: h.kv, host: async () => { throw new Error("HOST_DOWN"); }});
  assert.deepEqual(await failing.run(copy("a"), target, {confirmed: hash}), {kind: "error", code: "SETUP_UNAVAILABLE"});
  const refusing = worktreeSetupService({kv: h.kv, host: async () => ({ok: false, code: "INVALID_WORKTREE"})});
  assert.deepEqual(await refusing.run(copy("a"), target, {confirmed: hash}), {kind: "error", code: "INVALID_WORKTREE"});
});

test("only the owner's interface reads or writes the setting: an agent is refused", async () => {
  const h = harness();
  const handlers = setupHandlers(h.service, id => id === "ca" ? copy("a") : undefined, () => async destination => destination);
  const value = h.on();
  assert.equal((await handlers.setupSet({copyId: "ca", setup: value}, agent)).ok, false);
  assert.equal((await handlers.setupGet({copyId: "ca"}, agent)).ok, false);
  assert.equal(h.store.size, 0);
  assert.equal((await handlers.setupSet({copyId: "ca", setup: value}, owner)).ok, true);
  assert.equal((await handlers.setupGet({copyId: "ca"}, owner)).ok, true);
  assert.equal((await handlers.setupSet({copyId: "missing", setup: value}, owner)).ok, false);
});

test("an agent may not create a worktree, or any other write but stage, hunk and commit, with any permission", () => {
  const kinds = gitAction.options.map(option => option.shape.kind.value as GitAction["kind"]);
  for (const permission of ["none", "read", "write"] as const) assert.equal(agentAllows({kind: "worktree"} as GitAction, permission), false);
  for (const kind of kinds.filter(kind => !["status", "history", "worktrees", "branches", "diff", "compare", "outgoing", "sequence", "mergePreview", "conflict", "stashList", "stashShow", "branchCleanup", "commitCheck", "pullDefaults", "reflog", "resetPreview", "tags", "tagPreview", "pullPreview", "fileHistory", "fileBlame", "hunk", "stage", "commit"].includes(kind))) {
    assert.equal(agentAllows({kind} as GitAction, "write"), false, kind);
  }
});

test("the hash is stable for equal settings and differs in every part", () => {
  const a = setupConfig.parse({enabled: true, copy: ["a"], commands: [{argv: ["x"]}]});
  assert.equal(setupHash(a), setupHash(setupConfig.parse({commands: [{argv: ["x"]}], copy: ["a"], enabled: false})));
  assert.notEqual(setupHash(a), setupHash({...a, copy: ["b"]}));
  assert.match(setupHash(a), /^[a-f0-9]{64}$/);
});

test("after the interface made a worktree: unconfirmed does not run, the dialog's hash does, a folder that is not a new linked worktree never does", async () => {
  const h = harness();
  const c = copy("a");
  await h.service.set(c, h.on());
  const hash = (await h.service.get(c)).hash;
  const found = async (destination: string) => destination;
  assert.equal((await setupForNewWorktree(h.service, found, c, "/r/wt", undefined)).kind, "not-confirmed");
  assert.equal((await setupForNewWorktree(h.service, async () => null, c, "/r/wt", hash)).kind, "error");
  assert.equal((await setupForNewWorktree(h.service, async () => c.root, c, "/r/wt", hash)).kind, "error");
  assert.equal((await setupForNewWorktree(h.service, async () => { throw new Error("x"); }, c, "/r/wt", hash)).kind, "error");
  assert.equal(h.calls.length, 0);
  assert.equal((await setupForNewWorktree(h.service, found, c, "/r/wt", hash)).kind, "ran");
  assert.equal(h.calls.length, 1);
});

test("the git answer carries the setup's outcome, and the journal keeps one word of it", () => {
  const value = {root: "/r"};
  assert.deepEqual(withSetup(value, {kind: "none"}), {value, state: undefined});
  assert.deepEqual(withSetup(value, {kind: "ran", report: done}), {value: {root: "/r", setup: done}, state: "done"});
  assert.deepEqual(withSetup(value, {kind: "not-confirmed"}), {value: {root: "/r", setupSkipped: "not-confirmed"}, state: "not-confirmed"});
  assert.deepEqual(withSetup(value, {kind: "error", code: "X"}), {value: {root: "/r", setupSkipped: "error"}, state: "error"});
});

test("the owner prepares an existing worktree by hand: the same gate, the copy the owner has open as the source", async () => {
  const h = harness();
  const created = async (destination: string) => destination === "/r/wt" ? destination : null;
  const handlers = setupHandlers(h.service, id => id === "ca" ? copy("a") : undefined, () => created);
  await h.service.set(copy("a"), h.on());
  const hash = (await h.service.get(copy("a"))).hash;
  // An agent cannot.
  assert.equal((await handlers.setupRun({copyId: "ca", target: "/r/wt", hash}, agent)).ok, false);
  assert.equal(h.calls.length, 0);
  // A hash the owner did not see, an unknown copy and a folder that is not a linked worktree of it.
  const stale = await handlers.setupRun({copyId: "ca", target: "/r/wt", hash: "0".repeat(64)}, owner);
  assert.deepEqual([stale.ok, !stale.ok && stale.code], [false, "SETUP_CHANGED"]);
  assert.equal((await handlers.setupRun({copyId: "missing", target: "/r/wt", hash}, owner)).ok, false);
  const stranger = await handlers.setupRun({copyId: "ca", target: "/elsewhere", hash}, owner);
  assert.deepEqual([stranger.ok, !stranger.ok && stranger.code], [false, "INVALID_WORKTREE"]);
  assert.equal(h.calls.length, 0);
  // The owner, with the hash of what the dialog showed: it runs, from the open copy into that worktree.
  const ok = await handlers.setupRun({copyId: "ca", target: "/r/wt", hash}, owner);
  assert.equal(ok.ok, true);
  assert.deepEqual([h.calls[0]!.root, h.calls[0]!.target], ["/r/a", "/r/wt"]);
  // The setting is now remembered as confirmed: a dialog that showed an older version still runs nothing.
  const before = h.calls.length;
  const old = await handlers.setupRun({copyId: "ca", target: "/r/wt", hash: "1".repeat(64)}, owner);
  assert.deepEqual([old.ok, !old.ok && old.code], [false, "SETUP_CHANGED"]);
  assert.equal(h.calls.length, before);
  // A setting that is off runs nothing.
  await h.service.set(copy("a"), {...h.on(), enabled: false});
  const off = await handlers.setupRun({copyId: "ca", target: "/r/wt", hash: (await h.service.get(copy("a"))).hash}, owner);
  assert.deepEqual([off.ok, !off.ok && off.code], [false, "SETUP_OFF"]);
  assert.equal(h.calls.length, 1);
});
