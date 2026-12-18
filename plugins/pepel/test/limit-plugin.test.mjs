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
async function load({ override = 6, reading = {}, settings, before, extra = {} } = {}) {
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
    takeReading: async (at, options) => ({ live: sample(at), stored: options.store ? sample(at) : null }),
    load5: () => 1.0,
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
    { threadId: "thr_running001", title: "Build the page" },
    { threadId: "thr_starting01", title: null },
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
  assert.deepEqual(status.running, [{ threadId: "thr_s", title: null }]);
  assert.deepEqual(status.mains, [{ threadId: "thr_m", title: "Main" }]);
});

test("a running thread the directory does not know counts as a subthread, and an archived one is forgotten", async () => {
  const { harness } = await load();
  harness.sdk.stub("threads.list", async () => [row("thr_m", "active"), row("thr_u", "active")]);
  await harness.emitThreadEvent("thread.active", event("thr_m", null));
  let status = await harness.callRpc("limitStatus", null);
  assert.deepEqual([status.running.map((t) => t.threadId), status.mains.map((t) => t.threadId)], [["thr_u"], ["thr_m"]]);
  await harness.emitThreadEvent("thread.archived", event("thr_m", null, "idle"));
  status = await harness.callRpc("limitStatus", null);
  assert.deepEqual([status.running.map((t) => t.threadId), status.mains.map((t) => t.threadId)], [["thr_m", "thr_u"], []]);
});

test("a parent change moves the thread between the two lists at once", async () => {
  const { harness } = await load();
  harness.sdk.stub("threads.list", async () => [row("thr_x", "active")]);
  await harness.emitThreadEvent("thread.active", event("thr_x", null));
  assert.deepEqual((await harness.callRpc("limitStatus", null)).mains.map((t) => t.threadId), ["thr_x"]);
  await harness.emitThreadEvent("experimental_thread.parentChanged", { ...event("thr_x", "thr_m"), previousParentThreadId: null });
  const status = await harness.callRpc("limitStatus", null);
  assert.deepEqual([status.running.map((t) => t.threadId), status.mains], [["thr_x"], []]);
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
  assert.deepEqual(status.mains.map((t) => t.threadId), ["thr_m"]);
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
  assert.deepEqual(status.mains.map((t) => t.threadId), ["thr_m"]);
  assert.equal(seen?.aborted, true);
});
