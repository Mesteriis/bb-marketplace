/** The rules text for threads, and the provider the plugin registers for them. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { agentInstructions } from "../src/core/agent-instructions.ts";
import { createHotspot } from "../server.ts";

const ARCHIVE_SENTENCE =
  "When you no longer need a subthread — its work is accepted and its result is taken — archive it with `bb thread archive <id>`; do not leave finished subthreads open.";
const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

test("the main thread's text names the reason, the tools and stays short", () => {
  const text = agentInstructions({ subthread: false });
  for (const part of ["pepel_limit_status", "N of N subthreads running", "hotspot_history", "pepel_usage", "bb makosh-pepel status", "bb thread archive"]) {
    assert.ok(text.includes(part), part);
  }
  assert.ok(text.length <= 1100, `length ${text.length}`);
  assert.ok(text.includes(ARCHIVE_SENTENCE));
});

test("the subthread's text says so, keeps the sizing advice and stays short", () => {
  const text = agentInstructions({ subthread: true });
  assert.ok(text.includes("you are a subthread"));
  assert.ok(text.includes("pepel_limit_status"));
  assert.ok(text.includes(ARCHIVE_SENTENCE));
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

/** The plugin with `settings.get()` replaced by `read` (its onChange handler is kept). */
async function loadWithRead(read) {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-pepel" });
  harness.sdk.stub("threads.list", async () => []);
  const warnings = [];
  bb.log.warn = (message) => warnings.push(message);
  const define = bb.settings.define.bind(bb.settings);
  bb.settings.define = (schema) => {
    const real = define(schema);
    return { ...real, get: () => read(real) };
  };
  await createHotspot(bb, { takeReading: async () => ({ live: null, stored: null }) });
  return { harness, warnings };
}

test("an early settings change is not overwritten by the older initial read", async () => {
  let release;
  const { harness } = await loadWithRead(async (real) => {
    const values = await real.get();
    await new Promise((resolve) => { release = resolve; });
    return { ...values, agentInstructions: true };
  });
  await tick();
  await harness.setSettings({ agentInstructions: false });
  release();
  await tick();
  assert.equal(harness.registrations.instructionProvider(CTX("thr_m")), null);
});

test("a failed initial settings read warns once and leaves the default on", async () => {
  const { harness, warnings } = await loadWithRead(async () => {
    throw new Error("settings down");
  });
  await tick();
  assert.equal(warnings.filter((m) => m.includes("settings down")).length, 1);
  assert.equal(harness.registrations.instructionProvider(CTX("thr_m")), agentInstructions({ subthread: false }));
});

test("both variants say the limit is shared between main threads by priority", () => {
  for (const subthread of [false, true]) {
    const text = agentInstructions({ subthread });
    assert.ok(text.includes("shared between main threads by the priority the user set"), `subthread ${subthread}`);
    assert.ok(text.length <= 1100, `length ${text.length}`);
  }
});
