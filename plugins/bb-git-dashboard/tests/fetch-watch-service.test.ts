import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { fetchByUrl, indexBusy } from "../src/adapters/bb/auto-fetch-git.ts";
import { localGit, worktreeIdentity } from "../src/adapters/bb/local-git.ts";
import { createFetchWatch, SUMMARY_KEY, type FetchDeps, type Seen, type WatchCopy } from "../src/adapters/bb/fetch-watch-service.ts";
import { CYCLE_CEILING_MS, MAX_PAUSE_MS, type FetchMemo } from "../src/core/fetch-watch.ts";

let base: string;
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=F", "-c", "user.email=f@example.invalid", "-c", "protocol.file.allow=always", ...args], {cwd, encoding: "utf8"});
const commit = (cwd: string, name: string) => { writeFileSync(join(cwd, name), name + "\n"); git(cwd, "add", "."); git(cwd, "commit", "-qm", name); };
const dir = (name: string) => join(base, name);

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "fetch-watch-")));
  git(base, "init", "-q", "--bare", "-b", "main", "upstream.git");
  git(base, "clone", "-q", "upstream.git", "seed");
  commit(dir("seed"), "first"); git(dir("seed"), "push", "-q", "origin", "main");
  git(base, "clone", "-q", "upstream.git", "one");
  git(base, "clone", "-q", "upstream.git", "two");
});
afterEach(() => rmSync(base, {recursive: true, force: true}));
const advance = (name: string) => { commit(dir("seed"), name); git(dir("seed"), "push", "-q", "origin", "main"); };

function memoryKv() {
  const map = new Map<string, unknown>();
  return {map, kv: {
    async get<T>(key: string) { return map.get(key) as T | undefined; },
    async set(key: string, value: unknown) { map.set(key, structuredClone(value)); },
    async delete(key: string) { map.delete(key); },
    async list(prefix: string) { return [...map.keys()].filter(key => key.startsWith(prefix)); },
  }};
}

/** The real thing over temporary folders: Git fetches the local bare repository, the state is read by the plugin's own status. */
const realRead = (paths: Record<string, string>, log: string[]) => async (copy: WatchCopy, mode: "fetch" | "status"): Promise<Seen> => {
  log.push(copy.id + ":" + mode);
  if (mode === "fetch") await fetchByUrl(paths[copy.id]!, dir("upstream.git"), undefined);
  const state = await localGit(paths[copy.id]!, {kind: "status"});
  return {branch: state.branch ?? null, upstream: state.upstream ?? null, behind: state.behind ?? 0};
};

function harness(copies: WatchCopy[], read: FetchDeps["read"], over: Partial<FetchDeps> = {}) {
  const store = memoryKv();
  const sent: {title: string; body: string}[] = [];
  const logs: string[] = [];
  const clock = {t: 1_000_000};
  const settings = {enabled: true, minutes: 15};
  const deps: FetchDeps = {
    settings: async () => ({...settings}), copies: async () => copies, read, kv: store.kv,
    notify: async text => { sent.push(text); }, language: async () => "en", now: () => clock.t,
    wait: async () => {}, log: message => logs.push(message), ...over,
  };
  return {watch: createFetchWatch(deps), store, sent, logs, clock, settings};
}
const bodies = (h: {sent: {body: string}[]}) => h.sent.map(text => text.body);
const copyOf = (id: string, repository = "repo-" + id, name = id): WatchCopy => ({id, name, repository});

test("fetchByUrl updates the remote branches and leaves the work tree, the index and the local branch alone", async () => {
  writeFileSync(join(dir("one"), "scratch.txt"), "mine\n");
  const head = git(dir("one"), "rev-parse", "HEAD");
  advance("second");
  await fetchByUrl(dir("one"), dir("upstream.git"), undefined);
  assert.equal(git(dir("one"), "rev-parse", "HEAD"), head);
  assert.equal(git(dir("one"), "rev-list", "--count", "main..origin/main").trim(), "1");
  assert.equal(readFileSync(join(dir("one"), "scratch.txt"), "utf8"), "mine\n");
  assert.equal(git(dir("one"), "status", "--porcelain").trim(), "?? scratch.txt");
});

test("indexBusy sees the lock another Git command holds, in a plain copy and in a linked worktree", async () => {
  assert.equal(await indexBusy(dir("one")), false);
  writeFileSync(join(dir("one"), ".git/index.lock"), "");
  assert.equal(await indexBusy(dir("one")), true);
  rmSync(join(dir("one"), ".git/index.lock"));
  git(dir("one"), "worktree", "add", "-q", dir("linked"), "-b", "side");
  assert.equal(await indexBusy(dir("linked")), false);
  const lock = git(dir("linked"), "rev-parse", "--git-path", "index.lock").trim();
  writeFileSync(lock, "");
  assert.equal(await indexBusy(dir("linked")), true);
});

test("the first cycle is only a baseline; a later cycle where behind grew sends one notice, and silence while it does not grow", async () => {
  const log: string[] = [];
  const h = harness([copyOf("one", "r", "app")], realRead({one: dir("one")}, log));
  advance("a");
  await h.watch.cycle(new AbortController().signal);
  assert.deepEqual(h.sent, []);
  await h.watch.cycle(new AbortController().signal);
  assert.deepEqual(h.sent, []);
  advance("b");
  await h.watch.cycle(new AbortController().signal);
  assert.deepEqual(bodies(h), ["app: branch main is 2 behind its upstream"]);
  await h.watch.cycle(new AbortController().signal);
  await h.watch.cycle(new AbortController().signal);
  assert.equal(h.sent.length, 1);
  // the work tree and local branch were never touched
  assert.equal(git(dir("one"), "rev-list", "--count", "HEAD").trim(), "1");
  // it grows again after being up to date: a new notice
  git(dir("one"), "merge", "-q", "--ff-only", "origin/main");
  await h.watch.cycle(new AbortController().signal);
  assert.equal(h.sent.length, 1);
  advance("c");
  await h.watch.cycle(new AbortController().signal);
  assert.equal(h.sent.length, 2);
});

test("a restart takes a new baseline: what was missed while the plugin was off is not announced", async () => {
  const read = realRead({one: dir("one")}, []);
  const first = harness([copyOf("one")], read);
  await first.watch.cycle(new AbortController().signal);
  advance("while-off");
  const second = harness([copyOf("one")], read, {kv: first.store.kv});
  await second.watch.cycle(new AbortController().signal);
  assert.deepEqual(second.sent, []);
});

test("a detached HEAD and a branch without an upstream are never announced", async () => {
  const log: string[] = [];
  const h = harness([copyOf("one"), copyOf("two")], realRead({one: dir("one"), two: dir("two")}, log));
  await h.watch.cycle(new AbortController().signal);
  git(dir("one"), "checkout", "-q", "--detach");
  git(dir("two"), "checkout", "-q", "-b", "local-only");
  advance("x");
  await h.watch.cycle(new AbortController().signal);
  assert.deepEqual(h.sent, []);
});

test("a branch and project name with control and direction characters reaches the notice as code points", async () => {
  git(dir("one"), "checkout", "-q", "-b", "feat\u202Eevil", "origin/main");
  git(dir("one"), "push", "-q", "origin", "HEAD:refs/heads/feat\u202Eevil");
  git(dir("one"), "branch", "-q", "--set-upstream-to=origin/feat\u202Eevil");
  const h = harness([copyOf("one", "r", "pro\u2066ject\u0007")], realRead({one: dir("one")}, []));
  await h.watch.cycle(new AbortController().signal);
  git(dir("seed"), "fetch", "-q");
  git(dir("seed"), "checkout", "-q", "-b", "feat\u202Eevil", "origin/feat\u202Eevil");
  commit(dir("seed"), "evil"); git(dir("seed"), "push", "-q", "origin", "HEAD:refs/heads/feat\u202Eevil");
  await h.watch.cycle(new AbortController().signal);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent.map(text => text.body)[0], "proU+2066jectU+0007: branch featU+202Eevil is 1 behind its upstream");
});

test("the repository key of a real copy is its git-common-dir: two separate clones are both fetched, a clone and its linked worktree once", async () => {
  git(dir("one"), "worktree", "add", "-q", dir("linked"), "-b", "side");
  const key = async (name: string) => (await worktreeIdentity(dir(name))).repository;
  const [one, two, linked] = [await key("one"), await key("two"), await key("linked")];
  assert.notEqual(one, two);
  assert.equal(one, linked);
  const paths = {one: dir("one"), two: dir("two"), linked: dir("linked")};
  const clones: string[] = [];
  const separate = harness([copyOf("one", one), copyOf("two", two)], realRead(paths, clones));
  await separate.watch.cycle(new AbortController().signal);
  assert.deepEqual(clones.sort(), ["one:fetch", "two:fetch"]);
  const shared: string[] = [];
  const same = harness([copyOf("one", one), copyOf("linked", linked)], realRead(paths, shared));
  await same.watch.cycle(new AbortController().signal);
  assert.deepEqual(shared.map(line => line.split(":")[1]).sort(), ["fetch", "status"]);
  // a notice for the second clone's own branch works: it is fetched on its own
  advance("news");
  const notices = harness([copyOf("one", one, "first"), copyOf("two", two, "second")], realRead(paths, []));
  await notices.watch.cycle(new AbortController().signal);
  advance("more");
  await notices.watch.cycle(new AbortController().signal);
  assert.deepEqual(bodies(notices).sort(), ["first: branch main is 2 behind its upstream", "second: branch main is 2 behind its upstream"]);
});

test("copies sharing one repository key are fetched once a cycle; each copy still reports its own branch", async () => {
  const log: string[] = [];
  const h = harness([copyOf("one", "same"), copyOf("two", "same")], realRead({one: dir("one"), two: dir("two")}, log));
  await h.watch.cycle(new AbortController().signal);
  assert.deepEqual(log.filter(line => line.endsWith(":fetch")).length, 1);
  assert.equal(log.length, 2);
  assert.ok(log.some(line => line.endsWith(":status")));
});

test("a failing fetch skips the copy with a pause that grows, counts an error, and never stops the service", async () => {
  const calls: string[] = [];
  const read: FetchDeps["read"] = async copy => { calls.push(copy.id); if (copy.id === "bad") throw new Error("GIT_REJECTED"); return {branch: "main", upstream: "origin/main", behind: 0}; };
  const h = harness([copyOf("bad"), copyOf("good")], read);
  await h.watch.cycle(new AbortController().signal);
  const memo = h.store.map.get("fetch-watch/memo/bad") as FetchMemo;
  assert.equal(memo.failures, 1);
  assert.equal(memo.nextAt, h.clock.t + 30 * 60_000);
  assert.deepEqual(h.store.map.get(SUMMARY_KEY), {lastAt: h.clock.t, errors: 1, fetched: 1});
  // still paused: not tried; the good copy still is
  calls.length = 0; h.clock.t += 10 * 60_000;
  await h.watch.cycle(new AbortController().signal);
  assert.deepEqual(calls, ["good"]);
  // pause over: tried again, and the next pause is longer
  calls.length = 0; h.clock.t += 21 * 60_000;
  await h.watch.cycle(new AbortController().signal);
  assert.deepEqual(calls, ["bad", "good"]);
  assert.equal((h.store.map.get("fetch-watch/memo/bad") as FetchMemo).nextAt, h.clock.t + 60 * 60_000);
  // never for ever: the wait is capped
  for (let i = 0; i < 12; i++) { h.clock.t += MAX_PAUSE_MS + 1; await h.watch.cycle(new AbortController().signal); }
  assert.equal((h.store.map.get("fetch-watch/memo/bad") as FetchMemo).nextAt, h.clock.t + MAX_PAUSE_MS);
  // it recovers: failures reset
  const ok = harness([copyOf("bad")], async () => ({branch: "main", upstream: "origin/main", behind: 0}), {kv: h.store.kv, now: () => h.clock.t + MAX_PAUSE_MS + 1});
  await ok.watch.cycle(new AbortController().signal);
  assert.equal((h.store.map.get("fetch-watch/memo/bad") as FetchMemo).failures, 0);
});

test("a copy whose index is busy is skipped without an error and tried again next cycle", async () => {
  writeFileSync(join(dir("one"), ".git/index.lock"), "");
  const read: FetchDeps["read"] = async (copy, mode, signal) => {
    if (await indexBusy(dir("one"), signal)) throw new Error("INDEX_BUSY");
    return realRead({one: dir("one")}, [])(copy, mode);
  };
  const h = harness([copyOf("one")], read);
  await h.watch.cycle(new AbortController().signal);
  assert.deepEqual(h.store.map.get(SUMMARY_KEY), {lastAt: h.clock.t, errors: 0, fetched: 0});
  assert.equal(h.store.map.has("fetch-watch/memo/one"), false);
  rmSync(join(dir("one"), ".git/index.lock"));
  await h.watch.cycle(new AbortController().signal);
  assert.deepEqual(h.store.map.get(SUMMARY_KEY), {lastAt: h.clock.t, errors: 0, fetched: 1});
});

test("a copy outside the projects folder or without an account is left alone for a long time and is not an error", async () => {
  const h = harness([copyOf("x")], async () => { throw new Error("OUTSIDE_PROJECTS"); });
  await h.watch.cycle(new AbortController().signal);
  assert.equal((h.store.map.get(SUMMARY_KEY) as {errors: number}).errors, 0);
  assert.equal((h.store.map.get("fetch-watch/memo/x") as FetchMemo).nextAt, h.clock.t + MAX_PAUSE_MS);
});

test("a new cycle does not start while one is running", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let reads = 0;
  const h = harness([copyOf("one")], async () => { reads++; await gate; return {branch: "main", upstream: "origin/main", behind: 0}; });
  const first = h.watch.cycle(new AbortController().signal);
  await new Promise(resolve => setImmediate(resolve));
  // Without the guard this second cycle would wait on the same gate; the race lets the assertion fail instead of hanging.
  await Promise.race([h.watch.cycle(new AbortController().signal), new Promise(resolve => setTimeout(resolve, 100))]);
  assert.equal(reads, 1);
  release(); await first;
  await h.watch.cycle(new AbortController().signal);
  assert.equal(reads, 2);
});

test("with the setting off nothing is read, and the service looks at the setting again later", async () => {
  let reads = 0;
  const waits: number[] = [];
  const controller = new AbortController();
  const h = harness([copyOf("one")], async () => { reads++; return {branch: "main", upstream: "origin/main", behind: 0}; },
    {wait: async ms => { waits.push(ms); if (waits.length === 2) controller.abort(); }});
  h.settings.enabled = false;
  await h.watch.service.start(controller.signal);
  assert.equal(reads, 0);
  assert.deepEqual(waits, [60_000, 60_000]);
});

test("the service waits the configured interval and ends cleanly when stopped in the middle of a cycle", async () => {
  const controller = new AbortController();
  const read: FetchDeps["read"] = async copy => {
    if (copy.id === "b") { controller.abort(); throw new Error("GIT_RESULT_UNKNOWN"); }
    return {branch: "main", upstream: "origin/main", behind: 0};
  };
  const waits: number[] = [];
  const h = harness([copyOf("a"), copyOf("b"), copyOf("c")], read, {wait: async ms => { waits.push(ms); }});
  h.settings.minutes = 30;
  await h.watch.service.start(controller.signal);
  assert.deepEqual(waits, []);
  // the aborted read is not a failure of the copy
  assert.equal(h.store.map.has("fetch-watch/memo/b"), false);
  assert.equal(h.store.map.has("fetch-watch/memo/c"), false);
  const again = new AbortController();
  const second: number[] = [];
  const h2 = harness([copyOf("a")], async () => ({branch: "main", upstream: "origin/main", behind: 0}), {wait: async ms => { second.push(ms); again.abort(); }});
  h2.settings.minutes = 30;
  await h2.watch.service.start(again.signal);
  assert.deepEqual(second, [30 * 60_000]);
});

test("switching the setting off in the middle of a cycle stops it at once", async () => {
  const h = harness([copyOf("a"), copyOf("b")], async copy => { if (copy.id === "a") h.settings.enabled = false; return {branch: "main", upstream: "origin/main", behind: 0}; });
  const order = [...[copyOf("a"), copyOf("b")]];
  assert.equal(order.length, 2);
  await h.watch.cycle(new AbortController().signal);
  assert.equal(h.store.map.has("fetch-watch/memo/b"), false);
});

test("a cycle stops starting copies after its time ceiling; the stalest copies go first next time", async () => {
  const seen: string[] = [];
  const h = harness([copyOf("a"), copyOf("b"), copyOf("c")], async copy => { seen.push(copy.id); h.clock.t += CYCLE_CEILING_MS / 2; return {branch: "main", upstream: "origin/main", behind: 0}; });
  await h.watch.cycle(new AbortController().signal);
  assert.deepEqual(seen, ["a", "b"]);
  seen.length = 0;
  await h.watch.cycle(new AbortController().signal);
  assert.deepEqual(seen, ["c", "a"]);
});

test("a copy that is no longer attached loses its memory; a failing notice does not break the cycle", async () => {
  const h = harness([copyOf("a")], async () => ({branch: "main", upstream: "origin/main", behind: 0}));
  await h.store.kv.set("fetch-watch/memo/gone", {branch: "x", behind: 0, failures: 0, nextAt: 0, lastOkAt: 1});
  await h.watch.cycle(new AbortController().signal);
  assert.equal(h.store.map.has("fetch-watch/memo/gone"), false);
  let behind = 0;
  const g = harness([copyOf("a")], async () => ({branch: "main", upstream: "origin/main", behind: behind++}), {notify: async () => { throw new Error("no channel"); }});
  await g.watch.cycle(new AbortController().signal);
  await g.watch.cycle(new AbortController().signal);
  assert.equal((g.store.map.get(SUMMARY_KEY) as {errors: number}).errors, 0);
  assert.equal((g.store.map.get("fetch-watch/memo/a") as FetchMemo).behind, 1);
});

test("a copy that is not suitable is left out with its reason, listed by status, not counted as an error, and tried again only after a long pause", async () => {
  const reasons: Record<string, string> = {a: "UNSUITABLE_GITDIR", b: "UNSUITABLE_REMOTE", c: "UNSUITABLE_FETCH_REFSPEC", d: "UNSUITABLE_ALTERNATES"};
  const h = harness(["a", "b", "c", "d", "e"].map(id => copyOf(id, "r" + id, "name-" + id)), async copy => {
    if (reasons[copy.id]) throw new Error(reasons[copy.id]!);
    return {branch: "main", upstream: "origin/main", behind: 0};
  });
  await h.watch.cycle(new AbortController().signal);
  assert.equal((h.store.map.get(SUMMARY_KEY) as {errors: number}).errors, 0);
  const status = await h.watch.status();
  assert.deepEqual(status.skipped, [
    {copyId: "a", name: "name-a", code: "UNSUITABLE_GITDIR"}, {copyId: "b", name: "name-b", code: "UNSUITABLE_REMOTE"},
    {copyId: "c", name: "name-c", code: "UNSUITABLE_FETCH_REFSPEC"}, {copyId: "d", name: "name-d", code: "UNSUITABLE_ALTERNATES"}]);
  assert.equal((h.store.map.get("fetch-watch/memo/a") as FetchMemo).nextAt, h.clock.t + MAX_PAUSE_MS);
  // and the copy that is fine is not listed
  assert.equal(status.skipped.some(item => item.copyId === "e"), false);
});

test("a copy whose config changed while it was fetched sends no notice, stays out until the owner returns it, and is fetched again then", async () => {
  let changed = true, behind = 0;
  const h = harness([copyOf("a", "r", "app")], async () => {
    if (changed) throw new Error("UNSUITABLE_CONFIG_CHANGED");
    return {branch: "main", upstream: "origin/main", behind: behind++};
  });
  await h.watch.cycle(new AbortController().signal);
  assert.deepEqual(h.sent, []);
  assert.deepEqual((await h.watch.status()).skipped.map(item => item.code), ["UNSUITABLE_CONFIG_CHANGED"]);
  assert.equal((h.store.map.get("fetch-watch/memo/a") as FetchMemo).blocked, true);
  // never retried by time, however long it takes
  changed = false;
  for (let i = 0; i < 5; i++) { h.clock.t += MAX_PAUSE_MS + 1; await h.watch.cycle(new AbortController().signal); }
  assert.equal(behind, 0);
  // a restart does not release it either: the owner's memory is in the store
  const restarted = harness([copyOf("a", "r", "app")], async () => { behind++; return {branch: "main", upstream: "origin/main", behind: 0}; }, {kv: h.store.kv, now: () => h.clock.t});
  await restarted.watch.cycle(new AbortController().signal);
  assert.equal(behind, 0);
  // the owner returns it
  assert.equal(await h.watch.release("not-this-one"), 0);
  assert.equal(await h.watch.release("a"), 1);
  assert.deepEqual((await h.watch.status()).skipped, []);
  await h.watch.cycle(new AbortController().signal);
  assert.equal(behind, 1);
  assert.deepEqual(h.sent, []);
});

test("releasing without a name returns every copy that was left out", async () => {
  const h = harness([copyOf("a"), copyOf("b")], async () => { throw new Error("UNSUITABLE_CONFIG_CHANGED"); });
  await h.watch.cycle(new AbortController().signal);
  assert.equal((await h.watch.status()).skipped.length, 2);
  assert.equal(await h.watch.release(), 2);
  assert.equal((await h.watch.status()).skipped.length, 0);
});
