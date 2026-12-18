/** The rules text for threads, and the provider the plugin registers for them. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { agentInstructions } from "../src/core/agent-instructions.ts";
import { createHotspot } from "../server.ts";

const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

test("the main thread's text names the reason, the tools and stays short", () => {
  const text = agentInstructions({ subthread: false });
  for (const part of ["pepel_limit_status", "N of N subthreads running", "hotspot_history", "pepel_usage", "bb makosh-pepel status", "bb thread archive"]) {
    assert.ok(text.includes(part), part);
  }
  assert.ok(text.length <= 1100, `length ${text.length}`);
});

test("the subthread's text says so, keeps the sizing advice and stays short", () => {
  const text = agentInstructions({ subthread: true });
  assert.ok(text.includes("you are a subthread"));
  assert.ok(text.includes("pepel_limit_status"));
  assert.ok(text.includes("bb thread archive"));
  assert.ok(text.length <= 1100, `length ${text.length}`);
  assert.notEqual(text, agentInstructions({ subthread: false }));
});

async function load({ settings, threads = [] } = {}) {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-pepel", settings });
  harness.sdk.stub("threads.list", async () => threads);
  await createHotspot(bb, { takeReading: async () => ({ live: null, stored: null }) });
  await tick();
  return harness;
}

const CTX = (threadId) => ({ threadId, projectId: "prj_1" });

test("the plugin registers one provider, main text by default", async () => {
  const harness = await load();
  const provider = harness.registrations.instructionProvider;
  assert.equal(typeof provider, "function");
  assert.equal(provider(CTX("thr_unknown")), agentInstructions({ subthread: false }));
});

test("a thread with a parent in the directory gets the subthread text", async () => {
  const harness = await load({
    threads: [
      { id: "thr_m", parentThreadId: null },
      { id: "thr_s", parentThreadId: "thr_m" },
    ],
  });
  const provider = harness.registrations.instructionProvider;
  assert.equal(provider(CTX("thr_s")), agentInstructions({ subthread: true }));
  assert.equal(provider(CTX("thr_m")), agentInstructions({ subthread: false }));
});

test("with the setting off the provider returns null, and back on it returns text", async () => {
  const harness = await load({ settings: { agentInstructions: false } });
  const provider = harness.registrations.instructionProvider;
  assert.equal(provider(CTX("thr_m")), null);
  await harness.setSettings({ agentInstructions: true });
  assert.equal(provider(CTX("thr_m")), agentInstructions({ subthread: false }));
  await harness.setSettings({ agentInstructions: false });
  assert.equal(provider(CTX("thr_m")), null);
});

test("the provider never throws", async () => {
  const harness = await load();
  const provider = harness.registrations.instructionProvider;
  assert.doesNotThrow(() => provider(null));
  assert.doesNotThrow(() => provider(undefined));
});
