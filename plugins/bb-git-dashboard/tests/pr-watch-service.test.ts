import assert from "node:assert/strict";
import { test } from "node:test";
import { createPrWatcher } from "../src/adapters/bb/pr-watch-service.ts";
import type { ReadOutcome, WatchRead, WatchRef } from "../src/core/pr-watch.ts";

const HEAD = "a".repeat(40);
const ref = (number: number, over: Partial<WatchRef> = {}): WatchRef => ({forge: "gitlab", accountId: "acc", repo: "grp/proj", number, ...over});
const check = (name: string, state: WatchRead["checks"]["checks"][number]["state"]) => ({id: name, name, state, url: null});
const read = (over: Partial<WatchRead> = {}): WatchRead => ({url: "https://forge.example/pr", title: "T", state: "open", baseRefName: "main", mergeState: "clean",
  checks: {head: HEAD, checks: [check("build", "pending")]}, activity: [], pausedUntil: null, ...over});

function rig() {
  const data = new Map<string, unknown>();
  const clock = {now: 1_000_000};
  const sent: {threadId: string; text: string}[] = [];
  const states = new Map<string, "idle" | "busy" | "gone">();
  const reads: Record<string, () => Promise<ReadOutcome>> = {};
  const calls: number[] = [];
  let inFlight = 0, peak = 0, ids = 0;
  const watcher = createPrWatcher({
    kv: {get: async <T>(key: string) => data.get(key) as T | undefined, set: async (key, value) => { data.set(key, value); },
      delete: async key => { data.delete(key); }, list: async prefix => [...data.keys()].filter(key => key.startsWith(prefix))},
    threads: {state: async id => states.get(id) ?? "idle", send: async (threadId, text) => { sent.push({threadId, text}); }},
    read: async target => {
      calls.push(target.number);
      inFlight++; peak = Math.max(peak, inFlight);
      try { return await (reads[String(target.number)] ?? (async () => ({ok: true as const, value: read()})))(); } finally { inFlight--; }
    },
    now: () => clock.now, newId: () => "w" + ++ids, tickMs: 1, log: () => {},
  });
  const answer = (number: number, value: WatchRead) => { reads[String(number)] = async () => ({ok: true, value}); };
  return {watcher, data, clock, sent, states, reads, answer, calls, peak: () => peak};
}

test("starting baselines the pull request: nothing in the first read is news, and the answer says to end the turn", async () => {
  const {watcher, answer, sent, clock} = rig();
  answer(1, read({checks: {head: HEAD, checks: [check("lint", "failure")]}, activity: [{id: "c:1", line: "ann commented"}]}));
  const text = await watcher.watch("thr", ref(1));
  assert.match(text, /^Watching gitlab:grp\/proj#1 \(head aaaaaaa: 1 failing/);
  assert.match(text, /End your turn/);
  clock.now += 60_000;
  await watcher.poll();
  assert.deepEqual(sent, []);
});

test("a merged or closed pull request is refused: there is nothing to watch", async () => {
  const {watcher, answer} = rig();
  answer(1, read({state: "merged"}));
  await assert.rejects(watcher.watch("thr", ref(1)), /is merged, so there is nothing to watch/);
  assert.deepEqual(await watcher.list("thr"), []);
});

test("a read that fails refuses the start and keeps nothing", async () => {
  const {watcher, reads} = rig();
  reads["1"] = async () => ({ok: false, reason: "away", message: "PROVIDER_UNAVAILABLE"});
  await assert.rejects(watcher.watch("thr", ref(1)), /Could not read gitlab:grp\/proj#1/);
  assert.deepEqual(await watcher.list("thr"), []);
});

test("news goes out once, as one message with the news of every pull request, and not again at the next poll", async () => {
  const {watcher, answer, sent, clock} = rig();
  await watcher.watch("thr", ref(1));
  await watcher.watch("thr", ref(2));
  answer(1, read({checks: {head: HEAD, checks: [check("build", "failure")]}}));
  answer(2, read({activity: [{id: "c:9", line: "bob commented: “hi”"}]}));
  clock.now += 60_000;
  await watcher.poll();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.threadId, "thr");
  assert.match(sent[0]!.text, /gitlab:grp\/proj#1[\s\S]*Check failed: “build”[\s\S]*gitlab:grp\/proj#2[\s\S]*bob commented: “hi”/);
  clock.now += 60_000;
  await watcher.poll();
  assert.equal(sent.length, 1);
});

test("only watches that are due are read", async () => {
  const {watcher, calls, clock} = rig();
  await watcher.watch("thr", ref(1));
  calls.length = 0;
  clock.now += 10_000;
  await watcher.poll();
  assert.deepEqual(calls, []);
  clock.now += 30_000;
  await watcher.poll();
  assert.deepEqual(calls, [1]);
});

test("news waits while the thread is busy and is sent once when it is free", async () => {
  const {watcher, answer, sent, states, clock} = rig();
  await watcher.watch("thr", ref(1));
  answer(1, read({activity: [{id: "c:1", line: "ann commented: “x”"}]}));
  states.set("thr", "busy");
  clock.now += 60_000;
  await watcher.poll();
  assert.equal(sent.length, 0);
  clock.now += 60_000;
  await watcher.poll();
  assert.equal(sent.length, 0);
  states.set("thr", "idle");
  await watcher.poll();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.text, /ann commented: “x”/);
});

test("watching again keeps what the thread has heard and what waits", async () => {
  const {watcher, answer, sent, states, clock} = rig();
  answer(1, read({activity: [{id: "c:1", line: "old"}]}));
  await watcher.watch("thr", ref(1));
  answer(1, read({activity: [{id: "c:1", line: "old"}, {id: "c:2", line: "new one"}]}));
  states.set("thr", "busy");
  clock.now += 60_000;
  await watcher.poll();
  const again = await watcher.watch("thr", ref(1, {repo: "GRP/proj"}));
  assert.match(again, /^Already watching/);
  assert.equal((await watcher.list("thr")).length, 1);
  states.set("thr", "idle");
  await watcher.poll();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.text, /new one/);
  assert.equal(sent[0]!.text.includes("old"), false);
});

test("a forge that fails to answer does not lose the news that waits, and an away forge waits five minutes", async () => {
  const {watcher, answer, reads, sent, states, clock} = rig();
  await watcher.watch("thr", ref(1));
  answer(1, read({activity: [{id: "c:1", line: "ann commented: “kept”"}]}));
  states.set("thr", "busy");
  clock.now += 60_000;
  await watcher.poll();
  reads["1"] = async () => ({ok: false, reason: "away", message: "PROVIDER_UNAVAILABLE"});
  clock.now += 60_000;
  await watcher.poll();
  const [record] = await watcher.list("thr");
  assert.equal(record!.pending.length, 1);
  assert.equal(record!.failures, 0);
  assert.equal(record!.nextPollAt, clock.now + 300_000);
  states.set("thr", "idle");
  await watcher.poll();
  assert.match(sent[0]!.text, /kept/);
});

test("ten failed reads end the watch and the thread hears it", async () => {
  const {watcher, reads, sent, clock} = rig();
  await watcher.watch("thr", ref(1));
  reads["1"] = async () => ({ok: false, reason: "error", message: "PROVIDER_REJECTED"});
  for (let index = 0; index < 10; index++) { clock.now += 400_000; await watcher.poll(); }
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.text, /Stopped watching after 10 failed reads/);
  assert.deepEqual(await watcher.list("thr"), []);
});

test("a pull request the forge cannot find ends the watch at once", async () => {
  const {watcher, reads, sent, clock} = rig();
  await watcher.watch("thr", ref(1));
  reads["1"] = async () => ({ok: false, reason: "gone", message: "NOT_FOUND"});
  clock.now += 60_000;
  await watcher.poll();
  assert.match(sent[0]!.text, /cannot find the pull request/);
  assert.deepEqual(await watcher.list("thr"), []);
});

test("a merge is sent and the watch is dropped", async () => {
  const {watcher, answer, sent, clock} = rig();
  await watcher.watch("thr", ref(1));
  answer(1, read({state: "merged"}));
  clock.now += 60_000;
  await watcher.poll();
  assert.match(sent[0]!.text, /Merged\. The watch ended\./);
  assert.match(sent[0]!.text, /Nothing is watched now\./);
  assert.deepEqual(await watcher.list("thr"), []);
});

test("a thread that is gone loses its watches without a read or a message", async () => {
  const {watcher, calls, sent, states, clock} = rig();
  await watcher.watch("thr", ref(1));
  await watcher.watch("thr", ref(2));
  calls.length = 0;
  states.set("thr", "gone");
  clock.now += 60_000;
  await watcher.poll();
  assert.deepEqual(calls, []);
  assert.deepEqual(sent, []);
  assert.deepEqual(await watcher.list("thr"), []);
});

test("another thread cannot take a pull request; one whose owner is gone can", async () => {
  const {watcher, states} = rig();
  await watcher.watch("one", ref(1));
  await assert.rejects(watcher.watch("two", ref(1, {repo: "GRP/Proj"})), /Thread one already watches/);
  states.set("one", "gone");
  await watcher.watch("two", ref(1));
  assert.deepEqual(await watcher.list("one"), []);
  assert.equal((await watcher.list("two")).length, 1);
});

test("a thread watches at most five pull requests", async () => {
  const {watcher} = rig();
  for (let number = 1; number <= 5; number++) await watcher.watch("thr", ref(number));
  await assert.rejects(watcher.watch("thr", ref(6)), /already watches 5 pull requests/);
  await watcher.watch("other", ref(6));
  assert.equal(await watcher.stop("thr", ref(5)), true);
  await watcher.watch("thr", ref(7));
});

test("stopping removes the watch, says so when there was none, and a late read cannot revive it", async () => {
  const {watcher, reads, clock, sent} = rig();
  await watcher.watch("thr", ref(1));
  let release!: (outcome: ReadOutcome) => void;
  reads["1"] = () => new Promise<ReadOutcome>(resolve => { release = resolve; });
  clock.now += 60_000;
  const polling = watcher.poll();
  while (!release) await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(await watcher.stop("thr", ref(1)), true);
  release({ok: true, value: read({activity: [{id: "c:1", line: "late"}]})});
  await polling;
  assert.deepEqual(await watcher.list("thr"), []);
  assert.deepEqual(sent, []);
  assert.equal(await watcher.stop("thr", ref(1)), false);
});

test("at most four reads run at once", async () => {
  const {watcher, reads, clock, peak, calls} = rig();
  for (const owner of ["a", "b", "c", "d", "e", "f"]) await watcher.watch(owner, ref(owner.charCodeAt(0)));
  calls.length = 0;
  for (const number of [97, 98, 99, 100, 101, 102]) reads[String(number)] = () => new Promise(resolve => setTimeout(() => resolve({ok: true, value: read()}), 5));
  clock.now += 60_000;
  await watcher.poll();
  assert.equal(calls.length, 6);
  assert.equal(peak(), 4);
});

test("the watches survive a restart: a new watcher reads them from the store", async () => {
  const first = rig();
  await first.watcher.watch("thr", ref(1));
  const second = createPrWatcher({
    kv: {get: async <T>(key: string) => first.data.get(key) as T | undefined, set: async (key, value) => { first.data.set(key, value); },
      delete: async key => { first.data.delete(key); }, list: async prefix => [...first.data.keys()].filter(key => key.startsWith(prefix))},
    threads: {state: async () => "idle", send: async (threadId, text) => { first.sent.push({threadId, text}); }},
    read: async () => ({ok: true, value: read({activity: [{id: "c:1", line: "ann commented: “after restart”"}]})}),
    now: () => first.clock.now + 60_000, newId: () => "x", tickMs: 1, log: () => {},
  });
  assert.equal((await second.list("thr")).length, 1);
  await second.poll();
  assert.match(first.sent[0]!.text, /after restart/);
});

test("the service polls until it is aborted", async () => {
  const {watcher, calls, clock} = rig();
  await watcher.watch("thr", ref(1));
  calls.length = 0;
  clock.now += 60_000;
  const abort = new AbortController();
  const running = watcher.service.start(abort.signal);
  while (!calls.length) await new Promise(resolve => setTimeout(resolve, 1));
  abort.abort();
  await running;
  assert.ok(calls.length >= 1);
});

test("an unreadable record in the store is skipped, not fatal", async () => {
  const {watcher, data, clock} = rig();
  await watcher.watch("thr", ref(1));
  data.set("pr-watch/thr/garbage", {nonsense: true});
  clock.now += 60_000;
  await watcher.poll();
  assert.equal((await watcher.list("thr")).length, 1);
});
