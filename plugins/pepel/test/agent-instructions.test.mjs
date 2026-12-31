/** The rules text for threads, and the provider the plugin registers for them. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakePluginHost, makePluginAgentConfigurationContext } from "@get-bb/plugin-sdk/testing";
import { agentInstructions } from "../src/core/agent-instructions.ts";
import { createAgentInstructions } from "../src/adapters/bb/agent-instructions.ts";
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
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-pepel", agentSkillIds: ["makosh-pepel"], settings });
  harness.sdk.stub("threads.list", async () => threads);
  await createHotspot(bb, { takeReading: async () => ({ live: null, stored: null }) });
  await tick();
  return harness;
}

const configuredInstructions = async (harness, id) => {
  const resolved = await harness.behavior.resolveAgentConfiguration(makePluginAgentConfigurationContext({ thread: { id } }));
  return resolved.instructions;
};

test("the plugin registers one provider, main text by default", async () => {
  const harness = await load();
  assert.equal(await configuredInstructions(harness, "thr_unknown"), agentInstructions({ subthread: false }));
});

test("a thread with a parent in the directory gets the subthread text", async () => {
  const harness = await load({
    threads: [
      { id: "thr_m", parentThreadId: null },
      { id: "thr_s", parentThreadId: "thr_m" },
    ],
  });
  assert.equal(await configuredInstructions(harness, "thr_s"), agentInstructions({ subthread: true }));
  assert.equal(await configuredInstructions(harness, "thr_m"), agentInstructions({ subthread: false }));
});

test("with the setting off the provider returns null, and back on it returns text", async () => {
  const harness = await load({ settings: { agentInstructions: false } });
  assert.equal(await configuredInstructions(harness, "thr_m"), null);
  await harness.setSettings({ agentInstructions: true });
  assert.equal(await configuredInstructions(harness, "thr_m"), agentInstructions({ subthread: false }));
  await harness.setSettings({ agentInstructions: false });
  assert.equal(await configuredInstructions(harness, "thr_m"), null);
});

test("the instructions tolerate unavailable thread metadata", () => {
  const instructions = createAgentInstructions({ enabled: () => true, parentOf: () => { throw new Error("unavailable"); } });
  assert.equal(instructions("thr_missing"), null);
});

/** The plugin with `settings.get()` replaced by `read` (its onChange handler is kept). */
async function loadWithRead(read) {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-pepel", agentSkillIds: ["makosh-pepel"] });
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
  assert.equal(await configuredInstructions(harness, "thr_m"), null);
});

test("a failed initial settings read warns once and leaves the default on", async () => {
  const { harness, warnings } = await loadWithRead(async () => {
    throw new Error("settings down");
  });
  await tick();
  assert.equal(warnings.filter((m) => m.includes("settings down")).length, 1);
  assert.equal(await configuredInstructions(harness, "thr_m"), agentInstructions({ subthread: false }));
});

test("both variants say the limit is shared between main threads by priority", () => {
  for (const subthread of [false, true]) {
    const text = agentInstructions({ subthread });
    assert.ok(text.includes("shared between main threads by the priority the user set"), `subthread ${subthread}`);
    assert.ok(text.length <= 1100, `length ${text.length}`);
  }
});

test("карточка Империума пропускает вклад плагина, остальные треды сохраняют его", async () => {
  const harness = await load();
  try {
    const resolve = (pluginId) => harness.behavior.resolveAgentConfiguration(makePluginAgentConfigurationContext({
      origin: { kind: pluginId === null ? null : "fork", pluginId },
    }));
    const ordinary = await resolve(null);
    const registered = harness.inspection.registrations.agentTools;
    assert.deepEqual(ordinary.tools.map(tool => tool.name), registered.map(tool => tool.name));
    assert.deepEqual(ordinary.skills, ["makosh-pepel"]);
    for (const origin of ["automations", "side-chat"]) {
      assert.deepEqual(await resolve(origin), ordinary);
    }
    assert.deepEqual(await resolve("imperium"), { tools: [], skills: [], instructions: null });
    assert.equal(harness.registrations.instructionProvider, null);
    assert.equal(ordinary.instructions, agentInstructions({ subthread: false }));
  } finally {
    await harness.lifecycle.dispose();
  }
});
