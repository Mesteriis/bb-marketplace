/** The thread limit through the loaded plugin: sampler → limiter → RPC, CLI and agent tool. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakePluginHost, makeMessageDispatchHookContext } from "@get-bb/plugin-sdk/testing";
import { createHotspot } from "../server.ts";
import { LIMIT_CHANGED, LIMIT_STUCK } from "../lib/signals.ts";

const HOST = "host_qu7wvy3gxm";
const THREAD = "thr_busythread1";
const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

/** The plugin with a fake `bb concurrency-limit` and a sampler that reports `reading` once per run of the service. */
async function load({ override = 6, reading = {}, settings, before, extra = {}, measurement = {} } = {}) {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-pepel", settings });
  before?.(harness);
  harness.sdk.stub("threads.get", async ({ threadId }) => ({ id: threadId, title: "Busy build", status: "idle" }));
  const host = { override, automatic: 18 };
  const sets = [];
  const autos = [];
  const sample = (at) => ({
    at, thermal: 0, cpu: 80, load: 1.0, memory: null,
    threads: [{ threadId: THREAD, cpu: 60, processes: 3 }], procs: [],
    bb: { cpu: 60, memBytes: 1, processes: 3, app: { cpu: 0, memBytes: 0, processes: 0 }, threads: { cpu: 60, memBytes: 1, processes: 3 } },
    ...reading,
  });
  await createHotspot(bb, {
    takeReading: async (at, options) => ({ live: sample(at), stored: options.store ? sample(at) : null, ...measurement }),
    load5: () => 1.0,
    threadsReadWindowMs: 0,
    ...extra,
    limitCli: {
      read: async () => ({ hostId: HOST, override: host.override, effective: host.override ?? host.automatic, automatic: host.automatic }),
      set: async (hostId, limit) => {
        sets.push([hostId, limit]);
        host.override = limit;
        return true;
      },
      setAuto: async (hostId) => {
        autos.push(hostId);
        host.override = null;
        return true;
      },
    },
  });
  /** Runs the sampler until it has stored one sample. */
  async function sampleOnce() {
    const service = harness.runService("sampler");
    await tick();
    service.controller.abort();
    await service.done;
  }
  const signals = (channel) => harness.inspection.realtimeSignals.filter((signal) => signal.channel === channel);
  return { bb, harness, host, sets, autos, sampleOnce, signals };
}

test("a stored overloaded sample lowers the subthread limit, hands the host limit back to auto, and the app is told", async () => {
  const { harness, sets, autos, host, sampleOnce, signals } = await load({ reading: { load: 2.5 } });
  await sampleOnce();
  assert.deepEqual([sets, autos, host.override], [[], [HOST], null]);
  assert.equal(signals(LIMIT_CHANGED).length, 2, "the take-over and the lowering");
  const status = await harness.callRpc("limitStatus", null);
  assert.deepEqual([status.available, status.limit, status.auto, status.last.cause, status.last.load1], [true, 4, true, "load", 2.5]);
  const timeline = await harness.callRpc("timeline", { range: "24h" });
  assert.deepEqual(timeline.limits.map((row) => [row.from, row.to, row.source]), [[6, 4, "rule"], [6, 6, "migrate"]]);
});

test("without an injected runner the limit reads as unavailable and nothing is written", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-pepel" });
  await createHotspot(bb, {
    takeReading: async (at, options) => {
      const reading = { at, thermal: 0, cpu: 99, load: 3, memory: null, threads: [], procs: [], bb: null };
      return { live: reading, stored: options.store ? reading : null };
    },
  });
  const service = harness.runService("sampler");
  await tick();
  service.controller.abort();
  await service.done;
  const status = await harness.callRpc("limitStatus", null);
  assert.deepEqual([status.available, status.limit, status.last], [false, null, null]);
});

test("the Auto switch stops the rule and survives as a setting", async () => {
  const { bb, harness, sets, sampleOnce } = await load({ reading: { load: 2.5 } });
  const off = await harness.callRpc("limitAuto", { enabled: false });
  assert.equal(off.auto, false);
  await sampleOnce();
  assert.deepEqual(sets, []);
  assert.equal((await harness.callRpc("limitAuto", { enabled: true })).auto, true);
});

test("a hold from the app pins the limit; one above the host's automatic limit is refused", async () => {
  const { harness, sets, sampleOnce, signals } = await load({ reading: { load: 2.5 } });
  const held = await harness.callRpc("limitHold", { limit: 9, hours: 2 });
  assert.deepEqual([held.limit, held.hold.limit], [9, 9]);
  await sampleOnce();
  assert.deepEqual(sets, []);
  assert.equal((await harness.callRpc("limitStatus", null)).limit, 9, "held: the overloaded sample changed nothing");
  await assert.rejects(harness.callRpc("limitHold", { limit: 19, hours: 2 }), /automatic limit/);
  await assert.rejects(harness.callRpc("limitHold", { limit: 4, hours: 3 }));
  assert.equal((await harness.callRpc("limitRelease", null)).hold, null);
  assert.ok(signals(LIMIT_CHANGED).length >= 3);
});

test("stuck at the minimum names the busiest thread", async () => {
  const { sampleOnce, signals, sets, bb } = await load({ override: 2, reading: { load: 3 } });
  // Three stored samples in a row: the service is restarted with an old last sample each time.
  for (let i = 0; i < 3; i += 1) {
    bb.storage.database().prepare("DELETE FROM samples").run();
    await sampleOnce();
  }
  assert.deepEqual(sets, []);
  assert.deepEqual(signals(LIMIT_STUCK).map((signal) => signal.payload), [{ limit: 2, top: { threadId: THREAD, title: "Busy build" } }]);
});

test("the limit bounds come from settings", async () => {
  const { harness, sets, sampleOnce } = await load({ override: 10, settings: { limitMax: 8 } });
  await sampleOnce();
  assert.deepEqual(sets, []);
  assert.equal((await harness.callRpc("limitStatus", null)).limit, 8);
});

test("pepel_limit_status and bb makosh-pepel limit print the limit and its latest change", async () => {
  const { harness, sampleOnce } = await load({ reading: { load: 2.5 } });
  await sampleOnce();
  const tool = harness.registrations.agentTools.find((entry) => entry.name === "pepel_limit_status");
  const parsed = tool.parse({});
  assert.equal(parsed.ok, true);
  const text = await tool.execute(parsed.value, { threadId: "thr_caller0000", projectId: "proj_x", signal: new AbortController().signal });
  assert.match(text, /^Subthread limit 4 · auto\nMain threads are not counted; host host_qu7wvy3gxm allows 18 threads in all\.\nThe rule keeps the subthread limit within 2–12\.\nAutomatic adjustment: on\.\nRecent changes, newest first:\n  −2 at .+: load 2\.5× cores\n  \+0 at .+: taken over from the host limit$/);

  const cli = await harness.runCli(["limit"]);
  assert.equal(cli.exitCode, 0);
  assert.equal(cli.stdout, text);
  const json = JSON.parse((await harness.runCli(["limit", "--json"])).stdout);
  assert.deepEqual([json.limit, json.changes.length, json.changes[0].to], [4, 2, 4]);
});

test("no agent tool takes a limit, a hold or a switch", async () => {
  const { harness } = await load();
  const tool = harness.registrations.agentTools.find((entry) => entry.name === "pepel_limit_status");
  assert.equal(tool.parse({ limit: 12 }).ok === true ? Object.keys(tool.parse({ limit: 12 }).value).length : 0, 0);
  assert.equal(harness.registrations.agentTools.some((entry) => /limit_(set|hold|auto)/.test(entry.name)), false);
});

test("the limit status lists the threads that run a turn, and says so again when one starts or ends", async () => {
  const { harness, signals } = await load();
  harness.sdk.stub("threads.list", async () => [
    { id: "thr_running001", title: "Build the page", status: "active", updatedAt: 1, activity: {} },
    { id: "thr_starting01", title: null, status: "starting", updatedAt: 1, activity: {} },
    { id: "thr_idle000001", title: "Done yesterday", status: "idle", updatedAt: 1, activity: {} },
  ]);
  const status = await harness.callRpc("limitStatus", null);
  assert.deepEqual(status.running, [
    { threadId: "thr_running001", title: "Build the page", weight: 1 },
    { threadId: "thr_starting01", title: null, weight: 1 },
  ]);
  const before = signals(LIMIT_CHANGED).length;
  const thread = (id) => ({ thread: { id, projectId: "proj_x", status: "active" } });
  await harness.emitThreadEvent("thread.active", thread("thr_idle000001"));
  await harness.emitThreadEvent("thread.idle", { ...thread("thr_running001"), lastAssistantText: null });
  assert.equal(signals(LIMIT_CHANGED).length, before + 2);
});

test("when BB's threads cannot be listed the status still answers, with running unknown", async () => {
  const { harness, sampleOnce } = await load();
  await sampleOnce();
  harness.sdk.stub("threads.list", async () => {
    throw new Error("HTTP 503");
  });
  const status = await harness.callRpc("limitStatus", null);
  assert.deepEqual([status.available, status.limit, status.running], [true, 6, null]);
});

const row = (id, status) => ({ id, title: id === "thr_m" ? "Main" : null, status, updatedAt: 1, activity: {} });
const event = (id, parentThreadId, status = "active") => ({ thread: { id, projectId: "proj_x", status, parentThreadId } });
const dispatch = (harness, id, parentThreadId, extra = {}) =>
  harness.registrations.hooks["message.dispatch"](
    makeMessageDispatchHookContext({ thread: { id, status: "idle", parentThreadId }, host: { id: HOST }, ...extra }),
  );

test("the plugin registers one message.dispatch handler; a main thread proceeds and a subthread waits at a full limit", async () => {
  const { harness, sampleOnce } = await load({ override: 1, settings: { limitMin: 1 } });
  assert.equal(typeof harness.registrations.hooks["message.dispatch"], "function");
  await sampleOnce();
  harness.sdk.stub("threads.listRunning", async () => [{ id: "thr_s", hostId: HOST }]);
  await harness.emitThreadEvent("thread.active", event("thr_m", null));
  await harness.emitThreadEvent("thread.active", event("thr_s", "thr_m"));
  assert.deepEqual(await dispatch(harness, "thr_m2", null), { action: "proceed" });
  assert.deepEqual(await dispatch(harness, "thr_s2", "thr_m"), { action: "wait", reason: "1 of 1 subthreads running" });
});

test("the dispatch handler answers proceed when the running list fails", async () => {
  const { harness, sampleOnce } = await load({ override: 1, settings: { limitMin: 1 } });
  await sampleOnce();
  harness.sdk.stub("threads.listRunning", async () => {
    throw new Error("HTTP 503");
  });
  assert.deepEqual(await dispatch(harness, "thr_s2", "thr_m"), { action: "proceed" });
});

test("the limit status counts subthreads in running and lists main threads apart", async () => {
  const { harness } = await load();
  harness.sdk.stub("threads.list", async () => [row("thr_m", "active"), row("thr_s", "active"), row("thr_i", "idle")]);
  await harness.emitThreadEvent("thread.active", event("thr_m", null));
  await harness.emitThreadEvent("thread.active", event("thr_s", "thr_m"));
  const status = await harness.callRpc("limitStatus", null);
  assert.deepEqual(status.running, [{ threadId: "thr_s", title: null, weight: 1 }]);
  assert.deepEqual(status.families.map((f) => [f.threadId, f.title, f.running]), [["thr_m", "Main", 1]]);
});

test("a running thread the directory does not know counts as a subthread, and an archived one is forgotten", async () => {
  const { harness } = await load();
  harness.sdk.stub("threads.list", async () => [row("thr_m", "active"), row("thr_u", "active")]);
  await harness.emitThreadEvent("thread.active", event("thr_m", null));
  let status = await harness.callRpc("limitStatus", null);
  assert.deepEqual([status.running.map((t) => t.threadId), status.families.map((t) => t.threadId)], [["thr_u"], ["thr_m"]]);
  await harness.emitThreadEvent("thread.archived", event("thr_m", null, "idle"));
  status = await harness.callRpc("limitStatus", null);
  assert.deepEqual([status.running.map((t) => t.threadId), status.families.map((t) => t.threadId)], [["thr_m", "thr_u"], []]);
});

test("a parent change moves the thread between the two lists at once", async () => {
  const { harness } = await load();
  harness.sdk.stub("threads.list", async () => [row("thr_x", "active")]);
  await harness.emitThreadEvent("thread.active", event("thr_x", null));
  assert.deepEqual((await harness.callRpc("limitStatus", null)).families.map((t) => t.threadId), ["thr_x"]);
  await harness.emitThreadEvent("thread.idle", { ...event("thr_m", null, "idle"), lastAssistantText: null });
  await harness.emitThreadEvent("experimental_thread.parentChanged", { ...event("thr_x", "thr_m"), previousParentThreadId: null });
  const status = await harness.callRpc("limitStatus", null);
  assert.deepEqual(
    [status.running.map((t) => t.threadId), status.families.map((f) => [f.threadId, f.running])],
    [["thr_x"], [["thr_m", 1]]],
  );
});

test("a thread that frees its place asks BB to recheck the queue; so does a raised hold", async () => {
  const { harness, sampleOnce } = await load();
  await sampleOnce();
  const base = harness.recheckCount;
  await harness.emitThreadEvent("thread.idle", { ...event("thr_s", "thr_m", "idle"), lastAssistantText: null });
  await tick();
  assert.equal(harness.recheckCount, base + 1);
  await harness.callRpc("limitHold", { limit: 9, hours: 1 });
  await tick();
  assert.equal(harness.recheckCount, base + 2);
});

test("once the directory seed settles, BB is asked to recheck the queue; also when the thread list fails", async () => {
  const ok = await load({ before: (h) => h.sdk.stub("threads.list", async () => [row("thr_m", "idle")]) });
  await tick();
  assert.equal(ok.harness.recheckCount, 1);
  const failed = await load({ before: (h) => h.sdk.stub("threads.list", async () => { throw new Error("HTTP 503"); }) });
  await tick();
  assert.equal(failed.harness.recheckCount, 1);
});

for (const name of ["thread.failed", "thread.archived", "thread.deleted"]) {
  test(`${name} asks BB to recheck the queue`, async () => {
    const { harness } = await load();
    await tick();
    const base = harness.recheckCount;
    await harness.emitThreadEvent(name, { ...event("thr_s", "thr_m", "idle"), lastAssistantText: null });
    await tick();
    assert.equal(harness.recheckCount, base + 1);
  });
}

test("a parent change asks BB to recheck the queue", async () => {
  const { harness } = await load();
  await tick();
  const base = harness.recheckCount;
  await harness.emitThreadEvent("experimental_thread.parentChanged", { ...event("thr_x", null), previousParentThreadId: "thr_m" });
  await tick();
  assert.equal(harness.recheckCount, base + 1);
});

test("the status counts the subthreads on the limit's host, like the gate", async () => {
  const { harness, sampleOnce } = await load();
  await sampleOnce();
  harness.sdk.stub("threads.list", async () => [row("thr_a", "active"), row("thr_b", "active"), row("thr_c", "active"), row("thr_m", "active")]);
  harness.sdk.stub("threads.listRunning", async () => [
    { id: "thr_a", hostId: HOST },
    { id: "thr_b", hostId: HOST },
    { id: "thr_c", hostId: "host_other" },
    { id: "thr_m", hostId: "host_other" },
  ]);
  await harness.emitThreadEvent("thread.active", event("thr_m", null));
  for (const id of ["thr_a", "thr_b", "thr_c"]) await harness.emitThreadEvent("thread.active", event(id, "thr_m"));
  const status = await harness.callRpc("limitStatus", null);
  assert.deepEqual(status.running.map((t) => t.threadId), ["thr_a", "thr_b"]);
  assert.deepEqual(status.families.map((t) => t.threadId), ["thr_m"]);
});

test("the dispatch handler aborts the running-list request it abandons on timeout", async () => {
  const { harness, sampleOnce } = await load({ override: 1, settings: { limitMin: 1 }, extra: { listRunningTimeoutMs: 20 } });
  await sampleOnce();
  let seen = null;
  harness.sdk.stub("threads.listRunning", (args) => {
    seen = args?.signal ?? null;
    return new Promise(() => {});
  });
  assert.deepEqual(await dispatch(harness, "thr_s2", "thr_m"), { action: "proceed" });
  assert.equal(seen?.aborted, true);
});

test("the limit status gives up on a hung running list and shows every running subthread", async () => {
  const { harness, sampleOnce } = await load({ extra: { listRunningTimeoutMs: 20 } });
  await sampleOnce();
  let seen = null;
  harness.sdk.stub("threads.list", async () => [row("thr_a", "active"), row("thr_m", "active")]);
  harness.sdk.stub("threads.listRunning", (args) => {
    seen = args?.signal ?? null;
    return new Promise(() => {});
  });
  await harness.emitThreadEvent("thread.active", event("thr_m", null));
  await harness.emitThreadEvent("thread.active", event("thr_a", "thr_m"));
  const status = await harness.callRpc("limitStatus", null);
  assert.deepEqual(status.running.map((t) => t.threadId), ["thr_a"]);
  assert.deepEqual(status.families.map((t) => t.threadId), ["thr_m"]);
  assert.equal(seen?.aborted, true);
});

// Slice 2: the limit is shared between main threads by priority.
const queuedRow = (id, threadId, pluginId = "makosh-pepel") => ({
  id, threadId, waitingOn: { kind: "plugin", pluginId },
});
const titled = (id, title, status) => ({ id, title, status, updatedAt: 1, activity: {} });
const familiesById = (status) => Object.fromEntries(status.families.map((f) => [f.threadId, f]));

test("a family that used its share waits while a free place is kept for another family under its share", async () => {
  const { harness, sampleOnce } = await load({ override: 4 });
  await sampleOnce();
  harness.sdk.stub("threads.listRunning", async () => [{ id: "thr_a", hostId: HOST }, { id: "thr_b", hostId: HOST }]);
  await harness.emitThreadEvent("thread.active", event("thr_m1", null));
  await harness.emitThreadEvent("thread.active", event("thr_m2", null));
  for (const id of ["thr_a", "thr_b"]) await harness.emitThreadEvent("thread.active", event(id, "thr_m1"));
  await harness.emitThreadEvent("thread.idle", { ...event("thr_w", "thr_m2", "idle"), lastAssistantText: null });
  await harness.emitThreadEvent("message.queued", { entry: queuedRow("q1", "thr_w") });
  assert.deepEqual(await dispatch(harness, "thr_c", "thr_m1"), {
    action: "wait",
    reason: "2 of 2 places of this main thread used; a free place is kept for another",
  });
  // A row held by another plugin does not reserve a place.
  await harness.emitThreadEvent("message.queued", { entry: queuedRow("q1", "thr_w", "other-plugin") });
  assert.deepEqual(await dispatch(harness, "thr_c", "thr_m1"), { action: "proceed" });
});

for (const name of ["message.dispatched", "message.cancelled"]) {
  test(`${name} releases the waiting thread and asks BB to recheck the queue; message.queued does not`, async () => {
    const { harness, sampleOnce } = await load({ override: 4 });
    await sampleOnce();
    harness.sdk.stub("threads.listRunning", async () => [{ id: "thr_a", hostId: HOST }, { id: "thr_b", hostId: HOST }]);
    await harness.emitThreadEvent("thread.active", event("thr_m1", null));
    await harness.emitThreadEvent("thread.active", event("thr_m2", null));
    for (const id of ["thr_a", "thr_b"]) await harness.emitThreadEvent("thread.active", event(id, "thr_m1"));
    await harness.emitThreadEvent("thread.idle", { ...event("thr_w", "thr_m2", "idle"), lastAssistantText: null });
    await tick();
    const base = harness.recheckCount;
    await harness.emitThreadEvent("message.queued", { entry: queuedRow("q1", "thr_w") });
    await tick();
    assert.equal(harness.recheckCount, base, "a queued row must not trigger a recheck");
    await harness.emitThreadEvent(name, { entry: queuedRow("q1", "thr_w") });
    await tick();
    assert.equal(harness.recheckCount, base + 1);
    assert.deepEqual(await dispatch(harness, "thr_c", "thr_m1"), { action: "proceed" });
  });
}

test("a held row taken over by another plugin asks for one recheck; a repeat or a never-held row does not", async () => {
  const { harness } = await load();
  await tick();
  await harness.emitThreadEvent("message.queued", { entry: queuedRow("q1", "thr_w") });
  await tick();
  const base = harness.recheckCount;
  await harness.emitThreadEvent("message.queued", { entry: queuedRow("q1", "thr_w", "concurrency-limit") });
  await tick();
  assert.equal(harness.recheckCount, base + 1);
  await harness.emitThreadEvent("message.queued", { entry: queuedRow("q1", "thr_w", "concurrency-limit") });
  await harness.emitThreadEvent("message.queued", { entry: queuedRow("q9", "thr_zz", "concurrency-limit") });
  await tick();
  assert.equal(harness.recheckCount, base + 1);
});

// An RPC reports a thrown PluginCliError by its message; the codes (not_a_main_thread, unknown_thread) stay on the server side.
test("prioritySet refuses a subthread and an unknown thread", async () => {
  const { harness } = await load();
  await harness.emitThreadEvent("thread.active", event("thr_m1", null));
  await harness.emitThreadEvent("thread.active", event("thr_s", "thr_m1"));
  await assert.rejects(harness.callRpc("prioritySet", { threadId: "thr_s", priority: "high" }), /Thread thr_s is a subthread; only a main thread takes a priority/);
  await assert.rejects(harness.callRpc("prioritySet", { threadId: "thr_nobody", priority: "high" }), /No known thread thr_nobody/);
  await assert.rejects(harness.callRpc("prioritySet", { threadId: "thr_m1", priority: "urgent" }));
});

test("prioritySet changes the shares in the answer, asks for a recheck and tells the app", async () => {
  const { harness, sampleOnce, signals } = await load({ override: 4 });
  await sampleOnce();
  harness.sdk.stub("threads.list", async () => [
    titled("thr_m1", "First", "active"), titled("thr_m2", "Second", "active"), titled("thr_s1", null, "active"), titled("thr_s2", null, "active"),
  ]);
  harness.sdk.stub("threads.listRunning", async () => ["thr_m1", "thr_m2", "thr_s1", "thr_s2"].map((id) => ({ id, hostId: HOST })));
  await harness.emitThreadEvent("thread.active", event("thr_m1", null));
  await harness.emitThreadEvent("thread.active", event("thr_m2", null));
  await harness.emitThreadEvent("thread.active", event("thr_s1", "thr_m1"));
  await harness.emitThreadEvent("thread.active", event("thr_s2", "thr_m2"));
  const before = await harness.callRpc("limitStatus", null);
  assert.deepEqual(before.families, [
    { threadId: "thr_m1", title: "First", priority: "normal", running: 1, share: 2, waiting: 0, mainRunning: true, settable: true },
    { threadId: "thr_m2", title: "Second", priority: "normal", running: 1, share: 2, waiting: 0, mainRunning: true, settable: true },
  ]);
  await tick();
  const base = harness.recheckCount;
  const signalsBefore = signals(LIMIT_CHANGED).length;
  const after = await harness.callRpc("prioritySet", { threadId: "thr_m1", priority: "high" });
  await tick();
  assert.deepEqual(after.families, [
    { threadId: "thr_m1", title: "First", priority: "high", running: 1, share: 3, waiting: 0, mainRunning: true, settable: true },
    { threadId: "thr_m2", title: "Second", priority: "normal", running: 1, share: 1, waiting: 0, mainRunning: true, settable: true },
  ]);
  assert.equal(harness.recheckCount, base + 1);
  assert.equal(signals(LIMIT_CHANGED).length, signalsBefore + 1);
  // The same numbers are what the CLI prints.
  const cli = await harness.runCli(["limit"]);
  assert.match(cli.stdout, /\n  high        1 of 3  First \(thr_m1\)\n  normal      1 of 1  Second \(thr_m2\)\n/);
});

test("a dispatched or cancelled row Pepel was not holding does not ask for a recheck", async () => {
  const { harness } = await load();
  await tick();
  const base = harness.recheckCount;
  await harness.emitThreadEvent("message.dispatched", { entry: queuedRow("q7", "thr_w", "other-plugin") });
  await harness.emitThreadEvent("message.cancelled", { entry: queuedRow("q8", "thr_nobody") });
  await tick();
  assert.equal(harness.recheckCount, base);
});

test("deleting a main thread drops its priority and its waiting rows", async () => {
  const { harness, sampleOnce } = await load({ override: 4 });
  await sampleOnce();
  harness.sdk.stub("threads.list", async () => [titled("thr_m1", "First", "idle")]);
  harness.sdk.stub("threads.listRunning", async () => []);
  await harness.emitThreadEvent("thread.idle", { ...event("thr_m1", null, "idle"), lastAssistantText: null });
  await harness.callRpc("prioritySet", { threadId: "thr_m1", priority: "high" });
  await harness.emitThreadEvent("message.queued", { entry: queuedRow("q1", "thr_m1") });
  assert.deepEqual(familiesById(await harness.callRpc("limitStatus", null)).thr_m1, {
    threadId: "thr_m1", title: "First", priority: "high", running: 0, share: 4, waiting: 1, mainRunning: false, settable: true,
  });
  await harness.emitThreadEvent("thread.deleted", event("thr_m1", null, "idle"));
  harness.sdk.stub("threads.list", async () => [titled("thr_m1", "First", "active")]);
  await harness.emitThreadEvent("thread.active", event("thr_m1", null));
  assert.deepEqual(familiesById(await harness.callRpc("limitStatus", null)).thr_m1, {
    threadId: "thr_m1", title: "First", priority: "normal", running: 0, share: 0, waiting: 0, mainRunning: true, settable: true,
  });
});

test("an idle main thread with running subthreads is a family row that is not a running main thread", async () => {
  const { harness } = await load();
  harness.sdk.stub("threads.list", async () => [titled("thr_m", "Main", "idle"), titled("thr_s", null, "active")]);
  await harness.emitThreadEvent("thread.active", event("thr_m", null, "idle"));
  await harness.emitThreadEvent("thread.active", event("thr_s", "thr_m"));
  assert.deepEqual((await harness.callRpc("limitStatus", null)).families.map((f) => [f.threadId, f.running, f.mainRunning]), [["thr_m", 1, false]]);
});

test("archiving a main thread deletes its priority", async () => {
  const { harness } = await load();
  harness.sdk.stub("threads.list", async () => [titled("thr_m1", "First", "active")]);
  await harness.emitThreadEvent("thread.active", event("thr_m1", null));
  await harness.callRpc("prioritySet", { threadId: "thr_m1", priority: "high" });
  assert.equal(familiesById(await harness.callRpc("limitStatus", null)).thr_m1.priority, "high");
  await harness.emitThreadEvent("thread.archived", event("thr_m1", null, "idle"));
  await harness.emitThreadEvent("thread.active", event("thr_m1", null));
  assert.equal(familiesById(await harness.callRpc("limitStatus", null)).thr_m1.priority, "normal");
});

test("a thread with a priority that gets a parent counts in the family of the new root", async () => {
  const { harness, sampleOnce } = await load({ override: 4 });
  await sampleOnce();
  harness.sdk.stub("threads.list", async () => [
    titled("thr_m", "Main", "idle"), titled("thr_x", null, "active"), titled("thr_xs", null, "active"),
  ]);
  harness.sdk.stub("threads.listRunning", async () => ["thr_x", "thr_xs"].map((id) => ({ id, hostId: HOST })));
  await harness.emitThreadEvent("thread.active", event("thr_m", null, "idle"));
  await harness.emitThreadEvent("thread.active", event("thr_x", null));
  await harness.emitThreadEvent("thread.active", event("thr_xs", "thr_x"));
  await harness.callRpc("prioritySet", { threadId: "thr_x", priority: "high" });
  assert.deepEqual((await harness.callRpc("limitStatus", null)).families, [
    { threadId: "thr_x", title: null, priority: "high", running: 1, share: 4, waiting: 0, mainRunning: true, settable: true },
  ]);
  await harness.emitThreadEvent("experimental_thread.parentChanged", { ...event("thr_x", "thr_m"), previousParentThreadId: null });
  assert.deepEqual((await harness.callRpc("limitStatus", null)).families, [
    { threadId: "thr_m", title: "Main", priority: "normal", running: 2, share: 4, waiting: 0, mainRunning: false, settable: true },
  ]);
});

test("a family whose root has an unknown parent cannot take a priority", async () => {
  const { harness } = await load();
  harness.sdk.stub("threads.list", async () => [titled("thr_o", "Orphan", "active"), titled("thr_m", "Main", "active")]);
  harness.sdk.stub("threads.listRunning", async () => []);
  await harness.emitThreadEvent("thread.active", event("thr_o", "thr_gone"));
  await harness.emitThreadEvent("thread.active", event("thr_m", null));
  const rows = (await harness.callRpc("limitStatus", null)).families;
  assert.deepEqual(rows.map((f) => [f.threadId, f.settable]), [["thr_m", true], ["thr_o", false]]);
});

// Slice 6: who waits, why and for how long.
const child = (id, title, parentThreadId, status = "idle") => ({ id, title, status, parentThreadId, updatedAt: 1, activity: {} });
const ourRow = (id, threadId, createdAt, reason = "2 of 2 subthreads running", pluginId = "makosh-pepel") => ({
  id, threadId, createdAt, waitingOn: { kind: "plugin", pluginId, reason },
});
const FAMILY = [child("thr_m2", "Main two", null), child("thr_b1", "B1", "thr_m2")];

test("at start the plugin reads its queue rows once and lists them, longest first, in the limit status", async () => {
  const asked = [];
  const { harness } = await load({
    before: (h) => {
      h.sdk.stub("threads.list", async () => FAMILY);
      h.sdk.stub("threads.listRunning", async () => []);
      h.sdk.stub("threads.queue.list", async (args) => {
        asked.push(args);
        return [ourRow("q1", "thr_b1", 1000), ourRow("q2", "thr_other", 500, "x", "other-plugin"), { id: "q3" }];
      });
    },
  });
  await tick();
  assert.deepEqual(asked, [{ waitHolder: "plugin:makosh-pepel" }]);
  assert.deepEqual((await harness.callRpc("limitStatus", null)).queue, [
    { threadId: "thr_b1", title: "B1", familyId: "thr_m2", cause: "limit", reason: "2 of 2 subthreads running", since: 1000 },
  ]);
});

test("a queue read that fails leaves the queue empty, logs one warning and does not stop the plugin", async () => {
  const { harness } = await load({
    before: (h) => {
      h.sdk.stub("threads.list", async () => FAMILY);
      h.sdk.stub("threads.listRunning", async () => []);
      h.sdk.stub("threads.queue.list", async () => { throw new Error("HTTP 503"); });
    },
  });
  await tick();
  assert.deepEqual((await harness.callRpc("limitStatus", null)).queue, []);
  const warnings = harness.inspection.logEntries.filter((entry) => entry.level === "warn" && /queue/.test(entry.message));
  assert.equal(warnings.length, 1);
});

test("a row that arrives by event while the start-up read is in flight is neither lost nor doubled", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { harness } = await load({
    before: (h) => {
      h.sdk.stub("threads.list", async () => FAMILY);
      h.sdk.stub("threads.listRunning", async () => []);
      h.sdk.stub("threads.queue.list", async () => { await gate; return [ourRow("q1", "thr_b1", 1000)]; });
    },
  });
  await harness.emitThreadEvent("message.queued", { entry: ourRow("q1", "thr_b1", 1000) });
  await harness.emitThreadEvent("message.queued", { entry: ourRow("q2", "thr_m2", 2000, "4 of 4 subthreads running") });
  release();
  await tick();
  const queue = (await harness.callRpc("limitStatus", null)).queue;
  assert.deepEqual(queue.map((row) => [row.threadId, row.since]), [["thr_b1", 1000], ["thr_m2", 2000]]);
  await harness.emitThreadEvent("message.dispatched", { entry: ourRow("q1", "thr_b1", 1000) });
  assert.deepEqual((await harness.callRpc("limitStatus", null)).queue.map((row) => row.threadId), ["thr_m2"]);
});

test("an event row with an unknown reason keeps the text, and an unknown thread has no title or family", async () => {
  const { harness } = await load({
    before: (h) => {
      h.sdk.stub("threads.list", async () => []);
      h.sdk.stub("threads.listRunning", async () => []);
      h.sdk.stub("threads.queue.list", async () => []);
    },
  });
  await harness.emitThreadEvent("message.queued", { entry: ourRow("q1", "thr_gone", 1000, "held by something else") });
  assert.deepEqual((await harness.callRpc("limitStatus", null)).queue, [
    { threadId: "thr_gone", title: null, familyId: null, cause: null, reason: "held by something else", since: 1000 },
  ]);
});

test("the status lists at most 50 waiting threads, longest first", async () => {
  const { harness } = await load({
    before: (h) => {
      h.sdk.stub("threads.list", async () => []);
      h.sdk.stub("threads.listRunning", async () => []);
      h.sdk.stub("threads.queue.list", async () => Array.from({ length: 60 }, (_, i) => ourRow(`q${i}`, `thr_w${i}`, 60_000 - i)));
    },
  });
  await tick();
  const queue = (await harness.callRpc("limitStatus", null)).queue;
  assert.deepEqual([queue.length, queue[0].threadId, queue[49].threadId], [50, "thr_w59", "thr_w10"]);
});

test("pepel_limit_status and bb makosh-pepel limit print who waits", async () => {
  const since = Date.now() - 245_000;
  const { harness, sampleOnce } = await load({
    before: (h) => {
      h.sdk.stub("threads.list", async () => FAMILY);
      h.sdk.stub("threads.listRunning", async () => []);
      h.sdk.stub("threads.queue.list", async () => [ourRow("q1", "thr_b1", since, "4 of 4 subthreads running")]);
    },
  });
  await sampleOnce();
  const tool = harness.registrations.agentTools.find((entry) => entry.name === "pepel_limit_status");
  const text = await tool.execute(tool.parse({}).value, { threadId: "thr_caller0000", projectId: "proj_x", signal: new AbortController().signal });
  assert.match(text, /\nWaiting, longest first:\n  4 min  limit full  B1 \(thr_b1\)\n/);
  assert.equal((await harness.runCli(["limit"])).stdout, text);
});

test("the thread directory is filled from every page of the thread list", async () => {
  const pages = [];
  const { harness, sampleOnce } = await load({
    before: (h) => {
      const all = [child("thr_m", "Main", null), ...Array.from({ length: 249 }, (_, i) => child(`thr_s${i + 1}`, null, "thr_m"))];
      h.sdk.stub("threads.list", async (args) => {
        pages.push([args.offset ?? 0, args.limit]);
        return all.slice(args.offset ?? 0, (args.offset ?? 0) + args.limit);
      });
      h.sdk.stub("threads.queue.list", async () => []);
    },
  });
  await tick();
  assert.deepEqual(pages.slice(0, 2), [[0, 200], [200, 200]]);
  await harness.emitThreadEvent("message.queued", { entry: ourRow("q1", "thr_s249", 1000) });
  assert.equal((await harness.callRpc("limitStatus", null)).queue[0].familyId, "thr_m");
});

test("a row dispatched while the start-up queue read is in flight does not come back with its answer", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { harness } = await load({
    before: (h) => {
      h.sdk.stub("threads.list", async () => FAMILY);
      h.sdk.stub("threads.listRunning", async () => []);
      h.sdk.stub("threads.queue.list", async () => { await gate; return [ourRow("q1", "thr_b1", 1000)]; });
    },
  });
  await harness.emitThreadEvent("message.dispatched", { entry: ourRow("q1", "thr_b1", 1000) });
  release();
  await tick();
  assert.deepEqual((await harness.callRpc("limitStatus", null)).queue, []);
});

test("the app is told when the waiting set changes, once per change", async () => {
  const { harness, signals } = await load({
    before: (h) => {
      h.sdk.stub("threads.list", async () => FAMILY);
      h.sdk.stub("threads.listRunning", async () => []);
      h.sdk.stub("threads.queue.list", async () => []);
    },
  });
  await tick();
  const base = signals(LIMIT_CHANGED).length;
  await harness.emitThreadEvent("message.queued", { entry: ourRow("q1", "thr_b1", 1000) });
  assert.equal(signals(LIMIT_CHANGED).length, base + 1);
  await harness.emitThreadEvent("message.queued", { entry: ourRow("q1", "thr_b1", 1000) });
  assert.equal(signals(LIMIT_CHANGED).length, base + 1);
  await harness.emitThreadEvent("message.dispatched", { entry: ourRow("q1", "thr_b1", 1000) });
  assert.equal(signals(LIMIT_CHANGED).length, base + 2);
});

test("the thread list is read at most once per window for the status", async () => {
  let now = 50_000;
  let lists = 0;
  const { harness } = await load({
    extra: { threadsReadWindowMs: 2000, now: () => now },
    before: (h) => {
      h.sdk.stub("threads.list", async () => { lists += 1; return FAMILY; });
      h.sdk.stub("threads.listRunning", async () => []);
      h.sdk.stub("threads.queue.list", async () => []);
    },
  });
  await tick();
  now += 10_000;
  const base = lists;
  await harness.callRpc("limitStatus", null);
  await harness.callRpc("limitStatus", null);
  assert.equal(lists - base, 1);
  now += 2000;
  await harness.callRpc("limitStatus", null);
  assert.equal(lists - base, 2);
});

test("a thread event between two status calls inside the window makes the second list again", async () => {
  let lists = 0;
  const { harness } = await load({
    extra: { threadsReadWindowMs: 2000, now: () => 50_000 },
    before: (h) => {
      h.sdk.stub("threads.list", async () => { lists += 1; return FAMILY; });
      h.sdk.stub("threads.listRunning", async () => []);
      h.sdk.stub("threads.queue.list", async () => []);
    },
  });
  await tick();
  await harness.callRpc("limitStatus", null);
  const base = lists;
  await harness.callRpc("limitStatus", null);
  assert.equal(lists - base, 0, "nothing in between: the read is reused");
  await harness.emitThreadEvent("thread.idle", { thread: child("thr_b1", "B1", "thr_m2") });
  await harness.callRpc("limitStatus", null);
  assert.equal(lists - base, 1);
  await harness.emitThreadEvent("message.queued", { entry: ourRow("q1", "thr_b1", 1000) });
  await harness.callRpc("limitStatus", null);
  assert.equal(lists - base, 2, "a change of the waiting set also drops the read");
});

test("a start-up queue read that never answers is abandoned with one warning", async () => {
  const { harness } = await load({
    extra: { queueReadTimeoutMs: 20 },
    before: (h) => {
      h.sdk.stub("threads.list", async () => FAMILY);
      h.sdk.stub("threads.listRunning", async () => []);
      h.sdk.stub("threads.queue.list", () => new Promise(() => {}));
    },
  });
  await tick(100);
  const warnings = harness.inspection.logEntries.filter((entry) => entry.level === "warn" && /queue/.test(entry.message));
  assert.equal(warnings.length, 1);
  assert.deepEqual((await harness.callRpc("limitStatus", null)).queue, []);
});

// ---- the weight of a place (0.4, task 8) ----

/** A sampler whose stored samples carry `thr_s` at 18.75 % of an 8-core machine: 1.5 cores. */
const HEAVY_LOAD = { measurement: { threadShares: new Map([["thr_s", 18.75]]) }, extra: { cpuCores: 8 } };

/** Stores two samples in a row; the service is restarted with the old last sample each time. */
async function sampleTwice(loaded) {
  // BB reports `thr_s` running while the samples are stored: that is how the tracker knows whom to keep.
  loaded.harness.sdk.stub("threads.listRunning", async () => [{ id: "thr_s", hostId: HOST }]);
  for (let i = 0; i < 2; i += 1) {
    loaded.bb.storage.database().prepare("DELETE FROM samples").run();
    await loaded.sampleOnce();
  }
}

async function runOneHeavySubthread(loaded) {
  const { harness } = loaded;
  harness.sdk.stub("threads.listRunning", async () => [{ id: "thr_s", hostId: HOST }]);
  harness.sdk.stub("threads.list", async () => [
    { id: "thr_m", title: "Main", status: "active", updatedAt: 1, activity: {} },
    { id: "thr_s", title: "Heavy", status: "active", updatedAt: 1, activity: {} },
  ]);
  await harness.emitThreadEvent("thread.active", event("thr_m", null));
  await harness.emitThreadEvent("thread.active", event("thr_s", "thr_m"));
}

test("two stored samples at one and a half cores make the subthread weigh two places: the status says so and the limit of 2 is full", async () => {
  const loaded = await load({ override: 2, settings: { limitMin: 2 }, ...HEAVY_LOAD });
  await sampleTwice(loaded);
  await runOneHeavySubthread(loaded);
  const status = await loaded.harness.callRpc("limitStatus", null);
  assert.deepEqual(status.running, [{ threadId: "thr_s", title: "Heavy", weight: 2 }]);
  assert.deepEqual(await dispatch(loaded.harness, "thr_s2", "thr_m"), { action: "wait", reason: "2 of 2 subthreads running" });
});

test("one stored sample is not enough: the weight stays one", async () => {
  const loaded = await load({ override: 2, settings: { limitMin: 2 }, ...HEAVY_LOAD });
  loaded.harness.sdk.stub("threads.listRunning", async () => [{ id: "thr_s", hostId: HOST }]);
  await loaded.sampleOnce();
  await runOneHeavySubthread(loaded);
  assert.equal((await loaded.harness.callRpc("limitStatus", null)).running[0].weight, 1);
  assert.deepEqual(await dispatch(loaded.harness, "thr_s2", "thr_m"), { action: "proceed" });
});

test("with heavyWeight off the weight is one and the handler lets the new subthread in", async () => {
  const loaded = await load({ override: 2, settings: { limitMin: 2, heavyWeight: false }, ...HEAVY_LOAD });
  await sampleTwice(loaded);
  await runOneHeavySubthread(loaded);
  assert.equal((await loaded.harness.callRpc("limitStatus", null)).running[0].weight, 1);
  assert.deepEqual(await dispatch(loaded.harness, "thr_s2", "thr_m"), { action: "proceed" });
});

test("switching heavyWeight off takes effect without a restart", async () => {
  const loaded = await load({ override: 2, settings: { limitMin: 2 }, ...HEAVY_LOAD });
  await sampleTwice(loaded);
  await runOneHeavySubthread(loaded);
  assert.equal((await loaded.harness.callRpc("limitStatus", null)).running[0].weight, 2);
  await loaded.harness.setSettings({ heavyWeight: false });
  assert.equal((await loaded.harness.callRpc("limitStatus", null)).running[0].weight, 1);
});

test("a thread outside the eight busiest in the stored sample still counts: the tracker sees the full load", async () => {
  const loaded = await load({ override: 2, settings: { limitMin: 2 }, ...HEAVY_LOAD, reading: { threads: [] } });
  await sampleTwice(loaded);
  await runOneHeavySubthread(loaded);
  assert.equal((await loaded.harness.callRpc("limitStatus", null)).running[0].weight, 2);
});

test("a live reading never feeds the tracker", async () => {
  // Every reading, live or stored, reports a heavy thread; the plugin must feed the tracker from the stored one only.
  const calls = { live: 0, stored: 0 };
  const sample = (at) => ({
    at, thermal: 0, cpu: 10, load: 0.1, memory: null, threads: [], procs: [],
    bb: { cpu: 1, memBytes: 1, processes: 1, app: { cpu: 0, memBytes: 0, processes: 0 }, threads: { cpu: 1, memBytes: 1, processes: 1 } },
  });
  const loaded = await load({
    override: 2,
    settings: { limitMin: 2 },
    extra: {
      cpuCores: 8,
      liveIntervalMs: 10,
      watchLeaseMs: 5_000,
      takeReading: async (at, options) => {
        if (options.store) calls.stored += 1;
        else calls.live += 1;
        return { live: sample(at), stored: options.store ? sample(at) : null, threadShares: new Map([["thr_s", 18.75]]) };
      },
    },
  });
  loaded.harness.sdk.stub("threads.listRunning", async () => [{ id: "thr_s", hostId: HOST }]);
  await loaded.harness.callRpc("watch", null);
  const service = loaded.harness.runService("sampler");
  for (let waited = 0; calls.live < 3 && waited < 2_000; waited += 10) await tick(10);
  service.controller.abort();
  await service.done;
  assert.equal(calls.stored, 1, "only the first reading is due for storing");
  assert.ok(calls.live >= 3, `live readings were taken (${calls.live})`);
  await runOneHeavySubthread(loaded);
  assert.equal((await loaded.harness.callRpc("limitStatus", null)).running[0].weight, 1, "one stored reading, however many live ones");
});

// ---- a weight that changes must wake the queue and the popover ----

const quiet = { threadShares: new Map([["thr_s", 2.5]]) }; // 0.2 cores of 8
const busy = { threadShares: new Map([["thr_s", 18.75]]) }; // 1.5 cores of 8

/** A fake timer for the heavy mark's expiry; `fire` runs the newest live one. */
function fakeTimer() {
  const timers = [];
  return {
    timers,
    schedule: (run, ms) => {
      const timer = { run, ms, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    live: () => timers.filter((timer) => !timer.cancelled),
  };
}

async function heavyWithAWaiter({ extra = {}, settings = {} } = {}) {
  const measurement = { ...busy };
  const clock = { t: Date.now() };
  const timer = fakeTimer();
  const loaded = await load({ override: 2, settings: { limitMin: 2, ...settings }, measurement, extra: { cpuCores: 8, now: () => clock.t, schedule: timer.schedule, ...extra } });
  await loaded.sampleOnce();
  await sampleTwice(loaded);
  await runOneHeavySubthread(loaded);
  await tick();
  assert.equal((await loaded.harness.callRpc("limitStatus", null)).running[0].weight, 2);
  return { ...loaded, measurement, clock, timer };
}

test("a heavy subthread that stops being heavy frees its place: BB is asked to recheck the queue, once, and the popover is told", async () => {
  const h = await heavyWithAWaiter();
  const rechecks = h.harness.recheckCount;
  const changed = h.signals(LIMIT_CHANGED).length;
  Object.assign(h.measurement, quiet);
  await sampleTwice(h);
  await tick();
  assert.equal((await h.harness.callRpc("limitStatus", null)).running[0].weight, 1);
  assert.equal(h.harness.recheckCount - rechecks, 1, "one recheck for the change set");
  assert.equal(h.signals(LIMIT_CHANGED).length - changed, 1, "one signal for the change set");
});

test("a failing popover update does not skip the queue recheck for a cooled-down thread", async () => {
  const h = await heavyWithAWaiter();
  const rechecks = h.harness.recheckCount;
  const publish = h.bb.realtime.publish.bind(h.bb.realtime);
  h.bb.realtime.publish = (channel, payload) => {
    if (channel === LIMIT_CHANGED) throw new Error("popover gone");
    publish(channel, payload);
  };
  Object.assign(h.measurement, quiet);
  await sampleTwice(h);
  await tick();
  assert.equal(h.harness.recheckCount - rechecks, 1, "exactly one recheck although the publish threw");
});

test("a thread turning heavy tells the popover but frees nothing, so no recheck", async () => {
  const measurement = { ...quiet };
  const loaded = await load({ override: 2, settings: { limitMin: 2 }, measurement, extra: { cpuCores: 8 } });
  await loaded.sampleOnce();
  await sampleTwice(loaded);
  await tick();
  const rechecks = loaded.harness.recheckCount;
  const changed = loaded.signals(LIMIT_CHANGED).length;
  Object.assign(measurement, busy);
  await sampleTwice(loaded);
  await tick();
  assert.equal(loaded.harness.recheckCount - rechecks, 0);
  assert.equal(loaded.signals(LIMIT_CHANGED).length - changed, 1);
});

test("switching heavyWeight off while a thread is heavy asks for a recheck and tells the popover", async () => {
  const h = await heavyWithAWaiter();
  const rechecks = h.harness.recheckCount;
  const changed = h.signals(LIMIT_CHANGED).length;
  await h.harness.setSettings({ heavyWeight: false });
  await tick();
  assert.equal(h.harness.recheckCount - rechecks, 1);
  assert.equal(h.signals(LIMIT_CHANGED).length - changed, 1);
});

test("switching heavyWeight off with nobody heavy changes nothing", async () => {
  const loaded = await load({ override: 2, settings: { limitMin: 2 } });
  await loaded.sampleOnce();
  await tick();
  const rechecks = loaded.harness.recheckCount;
  const changed = loaded.signals(LIMIT_CHANGED).length;
  await loaded.harness.setSettings({ heavyWeight: false });
  await tick();
  assert.deepEqual([loaded.harness.recheckCount - rechecks, loaded.signals(LIMIT_CHANGED).length - changed], [0, 0]);
});

test("three intervals without a stored sample expire the heavy mark: one timer, one recheck, no repeats", async () => {
  const h = await heavyWithAWaiter();
  const [timer] = h.timer.live();
  assert.equal(h.timer.live().length, 1, "one timer, re-armed by each stored sample");
  assert.ok(timer.ms >= 180_000 && timer.ms < 181_000, `armed for the last sample plus three 60 s intervals (${timer.ms} ms)`);
  const rechecks = h.harness.recheckCount;
  const changed = h.signals(LIMIT_CHANGED).length;
  h.clock.t += 181_000;
  timer.run();
  await tick();
  assert.equal((await h.harness.callRpc("limitStatus", null)).running[0].weight, 1);
  assert.equal(h.harness.recheckCount - rechecks, 1);
  assert.equal(h.signals(LIMIT_CHANGED).length - changed, 1);
  assert.equal(h.timer.live().length, 0, "nothing is armed once nobody is heavy");
  timer.run();
  await tick();
  assert.equal(h.harness.recheckCount - rechecks, 1, "a stray second fire does not recheck again");
});
