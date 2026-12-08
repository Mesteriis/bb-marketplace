import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createHotspot } from "../server.ts";

const CHAT = "thr_cleanup001";
const IDLE = "thr_idle000001";
const ACTIVE = "thr_active0001";
const SHARED = "thr_shared0001";
const TOOL = "hotspot_cleanup_review";

function thread(id, environmentID, status, busy) {
  return { id, title: id, environmentID, status, busy, environmentHasRuntime: true };
}

const reading = {
  running: true,
  cliAvailable: true,
  appBytes: 1200,
  runtimeBytes: 700,
  threads: [
    thread(CHAT, "env_cleanup", "active", true),
    thread(IDLE, "env_idle", "idle", false),
    thread(ACTIVE, "env_shared", "active", true),
    thread(SHARED, "env_shared", "idle", false),
  ],
  runtimes: [
    { bytes: 200, threadIDs: [IDLE], isMaintenance: false },
    { bytes: 500, threadIDs: [SHARED, ACTIVE], isMaintenance: false },
  ],
};

async function load({ enabled = false, plugin = "hotspot", snapshot = reading, release } = {}) {
  const { bb, harness } = createFakePluginHost({ pluginId: "hotspot" });
  harness.sdk.stub("threads.get", async ({ threadId }) => ({
    id: threadId, title: "Test", titleFallback: null, status: "active", originPluginId: plugin,
  }));
  let reads = 0;
  const releases = [];
  await createHotspot(bb, {
    takeReading: async (at) => ({ live: { at, thermal: 0, cpu: 8, load: 0, threads: [], procs: [] }, stored: null }),
    releasePepel: release ?? (async (target) => {
      releases.push({ threadId: target.threadId, environmentId: target.environmentId });
      return "retained";
    }),
    readPepel: async () => {
      reads += 1;
      return snapshot;
    },
  });
  if (enabled) await harness.setSettings({ cleanupChat: true });
  const call = () => harness.callAgentTool(TOOL, { action: "preview" }, { threadId: CHAT });
  return { harness, call, releases, reads: () => reads };
}

test("cleanup is disabled by default and no Hotspot or rejected cleanup request reads PEPEL", async () => {
  const { harness, call, reads } = await load();
  assert.equal((await harness.callRpc("overview", null)).cleanupChat, false);
  assert.equal((await call()).isError, true);
  assert.equal(reads(), 0);
});

test("cleanup refuses a thread created outside Hotspot before reading PEPEL", async () => {
  const { call, reads } = await load({ enabled: true, plugin: null });
  assert.equal((await call()).isError, true);
  assert.equal(reads(), 0);
});

test("PEPEL preview excludes every idle thread sharing a runtime with active work", async () => {
  const { harness, call, reads } = await load({ enabled: true });
  assert.equal((await harness.callRpc("overview", null)).cleanupChat, true);
  assert.equal(reads(), 0);
  const answer = await call();
  assert.deepEqual(JSON.parse(answer.content[0].text), {
    appBytes: 1200,
    runtimeBytes: 700,
    candidates: [{ threadId: IDLE, environmentId: "env_idle", title: IDLE, estimatedBytes: 200 }],
  });
  assert.equal(reads(), 1);
});

test("PEPEL data from another BB instance or an invalid snapshot is not exposed", async () => {
  for (const snapshot of [null, { ...reading, threads: reading.threads.slice(1) }]) {
    const { call } = await load({ enabled: true, snapshot });
    const answer = await call();
    assert.equal(answer.isError, true);
    assert.doesNotMatch(JSON.stringify(answer), new RegExp(IDLE));
  }
});

test("responding to a panel review through the API records no local action and touches no resource", async () => {
  const { harness, reads } = await load({ enabled: true });
  const result = harness.callAgentTool(TOOL, { action: "review-panel" }, { threadId: CHAT });
  for (let attempt = 0; attempt < 20 && harness.inspection.pendingInteractions.length === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const [card] = harness.inspection.pendingInteractions;
  assert.equal(card.threadId, CHAT);
  assert.equal(card.rendererId, "cleanup-panel");
  harness.submitInteraction(card.id, { applied: true });
  assert.match((await result).content[0].text, /BB window shows whether/);
  assert.equal(reads(), 0);
});


async function pendingCard(harness) {
  for (let attempt = 0; attempt < 20 && harness.inspection.pendingInteractions.length === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(harness.inspection.pendingInteractions.length, 1);
  return harness.inspection.pendingInteractions[0];
}

test("a stale or busy PEPEL target cannot be put up for release", async () => {
  const { harness, releases } = await load({ enabled: true });
  const result = await harness.callAgentTool(TOOL, { action: "review-runtime", threadId: SHARED }, { threadId: CHAT });
  assert.equal(result.isError, true);
  assert.equal(harness.inspection.pendingInteractions.length, 0);
  assert.deepEqual(releases, []);
});

test("an API response on the card does not execute PEPEL and retires its review", async () => {
  const { harness, releases } = await load({ enabled: true });
  const result = harness.callAgentTool(TOOL, { action: "review-runtime", threadId: IDLE }, { threadId: CHAT });
  const card = await pendingCard(harness);
  assert.equal(card.rendererId, "cleanup-runtime");
  harness.submitInteraction(card.id, { approved: true });
  await result;
  assert.deepEqual(await harness.callRpc("applyRuntimeRelease", { planId: card.payload.planId }), { outcome: "expired" });
  assert.deepEqual(releases, []);
});

test("apply is one use, targets only the reviewed environment, and reports a retained runtime", async () => {
  const { harness, releases } = await load({ enabled: true });
  const request = harness.callAgentTool(TOOL, { action: "review-runtime", threadId: IDLE }, { threadId: CHAT });
  const card = await pendingCard(harness);
  assert.deepEqual(await harness.callRpc("applyRuntimeRelease", { planId: card.payload.planId }), { outcome: "retained" });
  assert.deepEqual(await harness.callRpc("applyRuntimeRelease", { planId: card.payload.planId }), { outcome: "expired" });
  assert.deepEqual(releases, [{ threadId: IDLE, environmentId: "env_idle" }]);
  harness.submitInteraction(card.id, null);
  await request;
});


test("dismissing a runtime review cancels a PEPEL confirmation already in flight", async () => {
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  const { harness } = await load({
    enabled: true,
    release: async (_target, signal) => {
      started(signal);
      return new Promise((resolve) => {
        const deadline = setTimeout(() => resolve("unavailable"), 500);
        signal.addEventListener("abort", () => {
          clearTimeout(deadline);
          resolve("cancelled");
        }, { once: true });
      });
    },
  });
  const result = harness.callAgentTool(TOOL, { action: "review-runtime", threadId: IDLE }, { threadId: CHAT });
  const card = await pendingCard(harness);
  const applied = harness.callRpc("applyRuntimeRelease", { planId: card.payload.planId });
  const signal = await ready;
  assert.equal(signal.aborted, false);
  harness.cancelInteraction(card.id);
  await result;
  assert.equal(signal.aborted, true);
  assert.deepEqual(await applied, { outcome: "cancelled" });
});
