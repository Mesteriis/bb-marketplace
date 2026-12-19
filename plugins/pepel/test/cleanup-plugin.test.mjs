/** Cleanup through the loaded plugin: RPC, CLI, and what stays out of agents' reach. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createHotspot } from "../server.ts";

const reading = (at) => ({ at, thermal: 0, cpu: 5, load: 0.1, memory: null, threads: [], procs: [], bb: null });

async function load(deps = {}) {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-pepel" });
  await createHotspot(bb, { takeReading: async (at, options) => ({ live: reading(at), stored: options.store ? reading(at) : null }), ...deps });
  return { bb, harness };
}

/** One Docker image row and what was removed. */
function imageSource() {
  const removed = [];
  const row = {
    id: "image:ubuntu:24.04", kind: "docker-images", title: "ubuntu:24.04", detail: "created 2 days ago",
    bytes: 141_000_000, preselected: false, skipped: null, fingerprint: "sha256:aa",
  };
  return {
    removed,
    source: {
      kind: "docker-images",
      collect: async () => ({ kind: "docker-images", unavailable: null, rows: [row] }),
      apply: async (entry) => {
        removed.push(entry.id);
        return { ok: true, detail: null };
      },
    },
  };
}

test("a plan from the app removes nothing; applying it removes the ticked row once", async () => {
  const { removed, source } = imageSource();
  const { harness } = await load({ cleanupSources: [source] });
  const plan = await harness.callRpc("cleanupPlan", null);
  assert.deepEqual(plan.reports.map((report) => [report.kind, report.rows.map((row) => row.id)]), [["docker-images", ["image:ubuntu:24.04"]]]);
  assert.deepEqual(removed, []);
  const outcome = await harness.callRpc("cleanupApply", { planId: plan.planId, rowIds: ["image:ubuntu:24.04"] });
  assert.deepEqual(outcome, { expired: false, results: [{ id: "image:ubuntu:24.04", ok: true, detail: null }], stale: [] });
  assert.deepEqual(await harness.callRpc("cleanupApply", { planId: plan.planId, rowIds: ["image:ubuntu:24.04"] }), { expired: true, results: [], stale: [] });
  assert.deepEqual(removed, ["image:ubuntu:24.04"]);
});

test("cleanupApply takes only a plan id the server minted", async () => {
  const { removed, source } = imageSource();
  const { harness } = await load({ cleanupSources: [source] });
  await assert.rejects(harness.callRpc("cleanupApply", { planId: "not-a-uuid", rowIds: ["image:ubuntu:24.04"] }));
  await assert.rejects(harness.callRpc("cleanupApply", { rowIds: ["image:ubuntu:24.04"] }));
  assert.deepEqual(removed, []);
});

test("without a runner there is nothing to clean and PEPEL reads as absent", async () => {
  const { harness } = await load();
  assert.deepEqual((await harness.callRpc("cleanupPlan", null)).reports, []);
  assert.deepEqual(await harness.callRpc("memoryFreePreview", null), { available: false, text: "PEPEL is not installed." });
  assert.deepEqual(await harness.callRpc("memoryFreeApply", null), { ok: false, text: "PEPEL is not installed." });
});

test("bb makosh-pepel cleanup prints the plan and removes nothing", async () => {
  const { removed, source } = imageSource();
  const { harness } = await load({ cleanupSources: [source] });
  const cli = await harness.runCli(["cleanup"]);
  assert.equal(cli.exitCode, 0);
  assert.equal(
    cli.stdout,
    "Docker images no container uses\n  ubuntu:24.04  141 MB  created 2 days ago\n\nNothing was removed. Remove from the Makosh Pepel page in BB, after ticking the rows.",
  );
  assert.deepEqual(JSON.parse((await harness.runCli(["cleanup", "--json"])).stdout).reports[0].rows.length, 1);
  assert.deepEqual(removed, []);
  assert.notEqual((await harness.runCli(["cleanup", "--yes"])).exitCode, 0, "the CLI has no way to apply");
});

test("free memory goes through the injected PEPEL and reports its words", async () => {
  const calls = [];
  const { harness } = await load({
    memoryFree: {
      preview: async () => (calls.push("preview"), { available: true, text: "13.4 GB of cached files become free" }),
      apply: async () => (calls.push("apply"), { ok: true, text: "Freed 13.4 GB." }),
    },
  });
  assert.equal((await harness.callRpc("memoryFreePreview", null)).text, "13.4 GB of cached files become free");
  assert.deepEqual(await harness.callRpc("memoryFreeApply", null), { ok: true, text: "Freed 13.4 GB." });
  assert.deepEqual(calls, ["preview", "apply"]);
});

test("agents get three read-only tools and nothing that cleans, kills or frees", async () => {
  const { harness } = await load({ cleanupSources: [imageSource().source] });
  assert.deepEqual(harness.registrations.agentTools.map((tool) => tool.name).sort(), ["hotspot_history", "pepel_limit_status", "pepel_usage"]);
});

test("a subthread that starts a turn after the plan was shown is stale and is not archived", async () => {
  const archived = [];
  const { harness } = await load({ run: async () => ({ code: 1, stdout: "", stderr: "" }) });
  const thread = (id, change) => ({
    id, title: id, status: "idle", parentThreadId: null, updatedAt: 0, pinnedAt: null, queuedWork: "none",
    hasPendingInteraction: false, lastReadAt: null, latestAttentionAt: 0,
    activity: { activeBackgroundAgentCount: 0, activeBackgroundCommandCount: 0, activePlanModeCount: 0, activeWorkflowCount: 0 },
    ...change,
  });
  let sub = thread("thr_s", { parentThreadId: "thr_m" });
  harness.sdk.stub("threads.list", async () => [thread("thr_m", { updatedAt: Date.now() }), sub]);
  harness.sdk.stub("threads.archive", async ({ threadId }) => (archived.push(threadId), { ok: true, archivedThreadIds: [threadId] }));
  const plan = await harness.callRpc("cleanupPlan", null);
  assert.deepEqual(plan.reports.find((report) => report.kind === "finished-subthreads").rows.map((row) => row.id), ["finished:thr_s"]);
  sub = { ...sub, status: "active", updatedAt: Date.now() };
  const outcome = await harness.callRpc("cleanupApply", { planId: plan.planId, rowIds: ["finished:thr_s"] });
  assert.deepEqual(outcome, { expired: false, results: [], stale: ["finished:thr_s"] });
  assert.deepEqual(archived, []);
});

test("an untouched finished subthread is archived once after confirmation, and the CLI only lists it", async () => {
  const archived = [];
  const { harness } = await load({ run: async () => ({ code: 1, stdout: "", stderr: "" }) });
  const thread = (id, change) => ({
    id, title: id, status: "idle", parentThreadId: null, updatedAt: 0, pinnedAt: null, queuedWork: "none",
    hasPendingInteraction: false, lastReadAt: null, latestAttentionAt: 0,
    activity: { activeBackgroundAgentCount: 0, activeBackgroundCommandCount: 0, activePlanModeCount: 0, activeWorkflowCount: 0 },
    ...change,
  });
  harness.sdk.stub("threads.list", async () => [thread("thr_m", { title: "Main", updatedAt: Date.now() }), thread("thr_s", { title: "S", parentThreadId: "thr_m" })]);
  harness.sdk.stub("threads.archive", async ({ threadId }) => (archived.push(threadId), { ok: true, archivedThreadIds: [threadId] }));
  const cli = await harness.runCli(["cleanup"]);
  assert.match(cli.stdout, /Finished subthreads\n {2}S {2}under Main · idle \d+ min/);
  assert.deepEqual(archived, []);
  const plan = await harness.callRpc("cleanupPlan", null);
  const outcome = await harness.callRpc("cleanupApply", { planId: plan.planId, rowIds: ["finished:thr_s"] });
  assert.deepEqual(outcome, { expired: false, results: [{ id: "finished:thr_s", ok: true, detail: "archived" }], stale: [] });
  assert.deepEqual(archived, ["thr_s"]);
});

test("with two ticked subthreads, one that starts a turn while the first is archived is left alone", async () => {
  const archived = [];
  const { harness } = await load({ run: async () => ({ code: 1, stdout: "", stderr: "" }) });
  const thread = (id, change) => ({
    id, title: id, status: "idle", parentThreadId: null, updatedAt: 0, pinnedAt: null, queuedWork: "none",
    hasPendingInteraction: false, lastReadAt: null, latestAttentionAt: 0,
    activity: { activeBackgroundAgentCount: 0, activeBackgroundCommandCount: 0, activePlanModeCount: 0, activeWorkflowCount: 0 },
    ...change,
  });
  const list = [thread("thr_m", { updatedAt: Date.now() }), thread("thr_a", { parentThreadId: "thr_m" }), thread("thr_b", { parentThreadId: "thr_m" })];
  harness.sdk.stub("threads.list", async () => list);
  harness.sdk.stub("threads.archive", async ({ threadId }) => {
    archived.push(threadId);
    list[2] = { ...list[2], status: "active", updatedAt: Date.now() };
    return { ok: true, archivedThreadIds: [threadId] };
  });
  const plan = await harness.callRpc("cleanupPlan", null);
  const outcome = await harness.callRpc("cleanupApply", { planId: plan.planId, rowIds: ["finished:thr_a", "finished:thr_b"] });
  assert.deepEqual(outcome, { expired: false, results: [{ id: "finished:thr_a", ok: true, detail: "archived" }], stale: ["finished:thr_b"] });
  assert.deepEqual(archived, ["thr_a"]);
});

test("the cleanup command says what it can list, finished subthreads included", async () => {
  const { harness } = await load();
  const help = await harness.runCli(["cleanup", "--help"]);
  assert.match(help.stdout + help.stderr, /finished subthreads/);
});
