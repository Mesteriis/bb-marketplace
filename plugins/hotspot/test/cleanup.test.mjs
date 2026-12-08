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

async function load({ enabled = false, plugin = "hotspot", snapshot = reading } = {}) {
  const { bb, harness } = createFakePluginHost({ pluginId: "hotspot" });
  harness.sdk.stub("threads.get", async ({ threadId }) => ({
    id: threadId, title: "Test", titleFallback: null, status: "active", originPluginId: plugin,
  }));
  let reads = 0;
  await createHotspot(bb, {
    takeReading: async (at) => ({ live: { at, thermal: 0, cpu: 8, load: 0, threads: [], procs: [] }, stored: null }),
    readPepel: async () => {
      reads += 1;
      return snapshot;
    },
  });
  if (enabled) await harness.setSettings({ cleanupChat: true });
  const call = () => harness.callAgentTool(TOOL, { action: "preview" }, { threadId: CHAT });
  return { harness, call, reads: () => reads };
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
    candidates: [{ threadId: IDLE, title: IDLE, estimatedBytes: 200 }],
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
