import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { validateWorktree, worktreeIdentity } from "../src/adapters/bb/local-git.ts";
import { createServerCheck, SUMMARY_KEY, type CheckDeps, type Looked, type WatchCopy } from "../src/adapters/bb/server-check-service.ts";
import { serverCheck } from "../src/adapters/bb/server-check-git.ts";
import { CYCLE_CEILING_MS, MAX_PAUSE_MS, type CheckMemo } from "../src/core/server-check.ts";

let base: string;
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=F", "-c", "user.email=f@example.invalid", "-c", "protocol.file.allow=always", ...args], {cwd, encoding: "utf8"});
const dir = (name: string) => join(base, name);
const SSH = "git@git.example.invalid:o/r.git";
const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40);

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "server-check-")));
  git(base, "init", "-q", "--bare", "-b", "main", "upstream.git");
  git(base, "clone", "-q", "upstream.git", "seed");
  writeFileSync(join(dir("seed"), "first"), "1\n"); git(dir("seed"), "add", "."); git(dir("seed"), "commit", "-qm", "first"); git(dir("seed"), "push", "-q", "origin", "main");
  for (const name of ["one", "two"]) { git(base, "clone", "-q", "upstream.git", name); git(dir(name), "remote", "set-url", "origin", SSH); }
});
afterEach(() => rmSync(base, {recursive: true, force: true}));
const advance = () => { writeFileSync(join(dir("seed"), "n" + Math.random()), "n\n"); git(dir("seed"), "add", "."); git(dir("seed"), "commit", "-qm", "n"); git(dir("seed"), "push", "-q", "origin", "main"); };
/** What the owner does with the Fetch button. */
const fetchByHand = (name: string) => git(dir(name), "fetch", "-q", dir("upstream.git"), "+refs/heads/*:refs/remotes/origin/*");

function memoryKv() {
  const map = new Map<string, unknown>();
  return {map, kv: {
    async get<T>(key: string) { return map.get(key) as T | undefined; },
    async set(key: string, value: unknown) { map.set(key, structuredClone(value)); },
    async delete(key: string) { map.delete(key); },
    async list(prefix: string) { return [...map.keys()].filter(key => key.startsWith(prefix)); },
  }};
}

/** The real thing over temporary folders: the check runs in its own empty folder and asks the local bare repository. */
const realRead = (paths: Record<string, string>, log: string[]): CheckDeps["read"] => async (copy, network) => {
  log.push(copy.id + ":" + (network ? "net" : "local"));
  const seen = await serverCheck({validate: () => validateWorktree(paths[copy.id]!), hosts: ["git.example.invalid"], https: [], network, test: {address: dir("upstream.git")}});
  return {branch: seen.branch, localSha: seen.localSha, heads: seen.heads};
};

function harness(copies: WatchCopy[], read: CheckDeps["read"], over: Partial<CheckDeps> = {}) {
  const store = memoryKv();
  const sent: {title: string; body: string}[] = [];
  const logs: string[] = [];
  const clock = {t: 1_000_000};
  const settings = {enabled: true, minutes: 15};
  const deps: CheckDeps = {
    settings: async () => ({...settings}), copies: async () => copies, read, kv: store.kv,
    notify: async text => { sent.push(text); }, language: async () => "en", now: () => clock.t,
    wait: async () => {}, log: message => logs.push(message), ...over,
  };
  return {watch: createServerCheck(deps), store, sent, logs, clock, settings};
}
const bodies = (h: {sent: {body: string}[]}) => h.sent.map(text => text.body);
const copyOf = (id: string, repository = "repo-" + id, name = id): WatchCopy => ({id, name, repository});
const looked = (serverSha: string | null, localSha: string | null = A, branch: string | null = "main"): Looked => ({branch, localSha, heads: serverSha ? {[branch ?? "main"]: serverSha} : {}});
const go = (h: {watch: {cycle(signal: AbortSignal): Promise<void>}}) => h.watch.cycle(new AbortController().signal);

test("on real Git: a baseline first, then one notice when the server moves, silence until it moves again, and silence once the owner has fetched", async () => {
  const h = harness([copyOf("one", "r", "app")], realRead({one: dir("one")}, []));
  advance();
  await go(h);                       // the server is ahead already: baseline, no notice
  await go(h);
  assert.deepEqual(h.sent, []);
  advance();
  await go(h);
  assert.deepEqual(bodies(h), ["app: the server has new commits for branch main"]);
  await go(h); await go(h);
  assert.equal(h.sent.length, 1);
  advance();
  await go(h);
  assert.equal(h.sent.length, 2);
  // the owner fetches: they agree, silence; the next server change speaks
  fetchByHand("one");
  await go(h);
  assert.equal(h.sent.length, 2);
  advance();
  await go(h);
  assert.equal(h.sent.length, 3);
});

test("the check never writes to a copy: tree, config, refs and branches are the same afterwards", async () => {
  const snapshot = () => [git(dir("one"), "for-each-ref"), git(dir("one"), "status", "--porcelain=v2", "--branch"), execFileSync("cat", [join(dir("one"), ".git/config")], {encoding: "utf8"}),
    git(dir("one"), "rev-parse", "HEAD"), git(dir("one"), "branch", "-a")].join("\n");
  const before = snapshot();
  const h = harness([copyOf("one")], realRead({one: dir("one")}, []));
  advance();
  await go(h); advance(); await go(h);
  assert.equal(h.sent.length, 1);
  assert.equal(snapshot(), before);
  assert.equal(git(dir("one"), "rev-list", "--count", "main..origin/main").trim(), "0");
});

test("a restart takes a new baseline: what the server did while the plugin was off is not announced", async () => {
  const read = realRead({one: dir("one")}, []);
  const first = harness([copyOf("one")], read);
  await go(first);
  advance();
  const second = harness([copyOf("one")], read, {kv: first.store.kv});
  await go(second);
  assert.deepEqual(second.sent, []);
  advance();
  await go(second);
  assert.equal(second.sent.length, 1);
});

test("a detached HEAD, a branch without a remote-tracking branch and a branch the server does not have are silent", async () => {
  const h = harness([copyOf("one"), copyOf("two")], realRead({one: dir("one"), two: dir("two")}, []));
  await go(h);
  git(dir("one"), "checkout", "-q", "--detach");
  git(dir("two"), "checkout", "-q", "-b", "local-only");
  advance();
  await go(h);
  assert.deepEqual(h.sent, []);
});

test("a copy's branch with control and direction characters and a project name like that reach the notice as code points", async () => {
  const branch = "feat\u202Eevil";
  git(dir("seed"), "push", "-q", "origin", "main:refs/heads/" + branch);
  git(dir("one"), "fetch", "-q", dir("upstream.git"), "+refs/heads/*:refs/remotes/origin/*");
  git(dir("one"), "checkout", "-q", "-b", branch, "origin/" + branch);
  const h = harness([copyOf("one", "r", "pro\u2066ject\u0007")], realRead({one: dir("one")}, []));
  await go(h);
  git(dir("seed"), "checkout", "-q", "-b", branch, "origin/main");
  writeFileSync(join(dir("seed"), "evil"), "e\n"); git(dir("seed"), "add", "."); git(dir("seed"), "commit", "-qm", "evil"); git(dir("seed"), "push", "-q", "origin", "HEAD:refs/heads/" + branch);
  await go(h);
  assert.deepEqual(bodies(h), ["proU+2066jectU+0007: the server has new commits for branch featU+202Eevil"]);
});

test("the server is asked once a cycle per repository: two clones are both asked, a clone and its linked worktree once", async () => {
  git(dir("one"), "worktree", "add", "-q", dir("linked"), "-b", "side");
  const key = async (name: string) => (await worktreeIdentity(dir(name))).repository;
  const [one, two, linked] = [await key("one"), await key("two"), await key("linked")];
  assert.notEqual(one, two);
  assert.equal(one, linked);
  const paths = {one: dir("one"), two: dir("two"), linked: dir("linked")};
  const clones: string[] = [];
  await go(harness([copyOf("one", one), copyOf("two", two)], realRead(paths, clones)));
  assert.deepEqual(clones.sort(), ["one:net", "two:net"]);
  const shared: string[] = [];
  await go(harness([copyOf("one", one), copyOf("linked", linked)], realRead(paths, shared)));
  assert.deepEqual(shared.map(line => line.split(":")[1]).sort(), ["local", "net"]);
  // each clone gets its own notice
  const h = harness([copyOf("one", one, "first"), copyOf("two", two, "second")], realRead(paths, []));
  await go(h); advance(); await go(h);
  assert.deepEqual(bodies(h).sort(), ["first: the server has new commits for branch main", "second: the server has new commits for branch main"]);
});

test("copies of one repository share the server's answer: a sibling's branch is compared with the same heads", async () => {
  const reads: [string, boolean][] = [];
  const h = harness([copyOf("a", "same", "main-copy"), copyOf("b", "same", "side-copy")], async (copy, network) => {
    reads.push([copy.id, network]);
    return copy.id === "a" ? {branch: "main", localSha: A, heads: {main: B, side: C}} : {branch: "side", localSha: A, heads: null};
  });
  await go(h);
  assert.deepEqual(reads, [["a", true], ["b", false]]);
  assert.deepEqual((h.store.map.get("server-check/memo/b") as CheckMemo).announced, {branch: "side", sha: C});
});

test("a failing check skips the copy with a pause that grows, counts an error, and never stops the service", async () => {
  const calls: string[] = [];
  const read: CheckDeps["read"] = async copy => { calls.push(copy.id); if (copy.id === "bad") throw new Error("CHECK_FAILED"); return looked(A); };
  const h = harness([copyOf("bad"), copyOf("good")], read);
  await go(h);
  const memo = h.store.map.get("server-check/memo/bad") as CheckMemo;
  assert.equal(memo.failures, 1);
  assert.equal(memo.nextAt, h.clock.t + 30 * 60_000);
  assert.deepEqual(h.store.map.get(SUMMARY_KEY), {lastAt: h.clock.t, errors: 1, checked: 1});
  calls.length = 0; h.clock.t += 10 * 60_000;
  await go(h);
  assert.deepEqual(calls, ["good"]);
  calls.length = 0; h.clock.t += 21 * 60_000;
  await go(h);
  assert.deepEqual(calls, ["bad", "good"]);
  assert.equal((h.store.map.get("server-check/memo/bad") as CheckMemo).nextAt, h.clock.t + 60 * 60_000);
  for (let i = 0; i < 12; i++) { h.clock.t += MAX_PAUSE_MS + 1; await go(h); }
  assert.equal((h.store.map.get("server-check/memo/bad") as CheckMemo).nextAt, h.clock.t + MAX_PAUSE_MS);
});

test("a copy that is not suitable is left out with its reason, listed by status, not counted as an error, and tried again only after a long pause", async () => {
  const reasons: Record<string, string> = {a: "UNSUITABLE_REMOTE", b: "NO_ORIGIN", c: "NO_ACCOUNT", d: "OUTSIDE_PROJECTS"};
  const h = harness(["a", "b", "c", "d", "e"].map(id => copyOf(id, "r" + id, "name-" + id)), async copy => { if (reasons[copy.id]) throw new Error(reasons[copy.id]!); return looked(A); });
  await go(h);
  assert.equal((h.store.map.get(SUMMARY_KEY) as {errors: number}).errors, 0);
  assert.deepEqual((await h.watch.status()).skipped, ["a", "b", "c", "d"].map(id => ({copyId: id, name: "name-" + id, code: reasons[id]!})));
  assert.equal((h.store.map.get("server-check/memo/a") as CheckMemo).nextAt, h.clock.t + MAX_PAUSE_MS);
});

test("the status gives names without control and direction characters, and a copy that becomes suitable leaves the list", async () => {
  let suitable = false;
  const h = harness([copyOf("a", "r", "we\u202Eb\n")], async () => { if (!suitable) throw new Error("UNSUITABLE_REMOTE"); return looked(A); });
  await go(h);
  assert.deepEqual((await h.watch.status()).skipped.map(item => item.name), ["weU+202EbU+000A"]);
  suitable = true; h.clock.t += MAX_PAUSE_MS + 1;
  await go(h);
  assert.deepEqual((await h.watch.status()).skipped, []);
});

test("a new cycle does not start while one is running", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let reads = 0;
  const h = harness([copyOf("one")], async () => { reads++; await gate; return looked(A); });
  const first = go(h);
  await new Promise(resolve => setImmediate(resolve));
  // Without the guard this second cycle would wait on the same gate; the race lets the assertion fail instead of hanging.
  await Promise.race([go(h), new Promise(resolve => setTimeout(resolve, 100))]);
  assert.equal(reads, 1);
  release(); await first;
  await go(h);
  assert.equal(reads, 2);
});

test("with the setting off nothing is read, and the service looks at the setting again later", async () => {
  let reads = 0;
  const waits: number[] = [];
  const controller = new AbortController();
  const h = harness([copyOf("one")], async () => { reads++; return looked(A); }, {wait: async ms => { waits.push(ms); if (waits.length === 2) controller.abort(); }});
  h.settings.enabled = false;
  await h.watch.service.start(controller.signal);
  assert.equal(reads, 0);
  assert.deepEqual(waits, [60_000, 60_000]);
});

test("the service waits the configured interval and ends cleanly when stopped in the middle of a cycle", async () => {
  const controller = new AbortController();
  const h = harness([copyOf("a"), copyOf("b"), copyOf("c")], async copy => { if (copy.id === "b") { controller.abort(); throw new Error("CHECK_FAILED"); } return looked(A); }, {wait: async () => { throw new Error("must not wait"); }});
  h.settings.minutes = 30;
  await h.watch.service.start(controller.signal);
  assert.equal(h.store.map.has("server-check/memo/b"), false);
  assert.equal(h.store.map.has("server-check/memo/c"), false);
  const again = new AbortController();
  const waits: number[] = [];
  const h2 = harness([copyOf("a")], async () => looked(A), {wait: async ms => { waits.push(ms); again.abort(); }});
  h2.settings.minutes = 30;
  await h2.watch.service.start(again.signal);
  assert.deepEqual(waits, [30 * 60_000]);
});

test("switching the setting off in the middle of a cycle stops it at once", async () => {
  const h = harness([copyOf("a"), copyOf("b")], async copy => { if (copy.id === "a") h.settings.enabled = false; return looked(A); });
  await go(h);
  assert.equal(h.store.map.has("server-check/memo/b"), false);
});

test("a cycle stops starting copies after its time ceiling; the copies looked at longest ago go first next time", async () => {
  const seen: string[] = [];
  const h = harness([copyOf("a"), copyOf("b"), copyOf("c")], async copy => { seen.push(copy.id); h.clock.t += CYCLE_CEILING_MS / 2; return looked(A); });
  await go(h);
  assert.deepEqual(seen, ["a", "b"]);
  seen.length = 0;
  await go(h);
  assert.deepEqual(seen, ["c", "a"]);
});

test("a copy that is no longer attached loses its memory; a failing notice does not break the cycle", async () => {
  const h = harness([copyOf("a")], async () => looked(A));
  await h.store.kv.set("server-check/memo/gone", {branch: "x", failures: 0, nextAt: 0, lastOkAt: 1});
  await go(h);
  assert.equal(h.store.map.has("server-check/memo/gone"), false);
  let server = A;
  const g = harness([copyOf("a")], async () => looked(server, "0".repeat(40)), {notify: async () => { throw new Error("no channel"); }});
  await go(g);
  server = B;
  await go(g);
  assert.equal((g.store.map.get(SUMMARY_KEY) as {errors: number}).errors, 0);
  assert.deepEqual((g.store.map.get("server-check/memo/a") as CheckMemo).announced, {branch: "main", sha: B});
});

import { lsRemoteHeads } from "../src/adapters/bb/server-check-git.ts";

test("a branch named like a property every object has is looked up as a branch: absent on the server means silence, every cycle", async () => {
  for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    const h = harness([copyOf("a")], async () => ({branch: name, localSha: A, heads: {main: B}}));
    await go(h); await go(h); await go(h);
    assert.deepEqual(h.sent, [], name);
    assert.equal((h.store.map.get("server-check/memo/a") as CheckMemo).announced, null, name);
  }
  // and when the server does have such a branch it is compared like any other
  const real = JSON.parse('{"constructor": "' + B + '", "__proto__": "' + C + '"}') as Record<string, string>;
  const h = harness([copyOf("a")], async () => ({branch: "__proto__", localSha: A, heads: real}));
  await go(h); await go(h);
  assert.deepEqual((h.store.map.get("server-check/memo/a") as CheckMemo).announced, {branch: "__proto__", sha: C});
});

test("the server's branches keep names like constructor and __proto__ as own entries, and a name too long for the answer is skipped, not fatal", async () => {
  const long = Array.from({length: 130}, () => "x").join("/");
  assert.ok(long.length > 250);
  git(dir("seed"), "push", "-q", "origin", "main:refs/heads/constructor", "main:refs/heads/__proto__", "main:refs/heads/" + long, "main:refs/heads/ok/name");
  const heads = await lsRemoteHeads(dir("upstream.git"), undefined);
  assert.deepEqual(Object.keys(heads).sort(), ["__proto__", "constructor", "main", "ok/name"].sort());
  assert.equal(Object.hasOwn(heads, "__proto__"), true);
  assert.equal(Object.getPrototypeOf(heads), Object.prototype);
  // a copy on that long branch is simply silent; the rest of the check works
  const seen = await serverCheck({validate: () => validateWorktree(dir("one")), hosts: ["git.example.invalid"], https: [], network: true, test: {address: dir("upstream.git")}});
  assert.equal(seen.branch, "main");
  assert.ok(seen.heads && Object.keys(seen.heads).every(name => name.length <= 250));
});
