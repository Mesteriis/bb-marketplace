import { deepEqual } from "node:assert/strict";
import { test } from "node:test";
import { createFakePluginHost, makePluginAgentConfigurationContext } from "@get-bb/plugin-sdk/testing";

import { registerHooks } from "node:module";

// Node не перенаправляет импорты исходников так, как это делает сборщик BB.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".") || error.code !== "ERR_MODULE_NOT_FOUND") throw error;
      return next(specifier.replace(/\.js$/, "") + ".ts", context);
    }
  },
});

const { default: plugin } = await import("../server.ts");

test("карточка Империума не получает вклад плагина, остальные треды сохраняют его", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "design-canvas", agentSkillIds: ["canvas"] });
  try {
    harness.sdk.stub("system.config", () => ({ primaryHostId: "host-test" }));
    await plugin(bb);
    const resolve = (pluginId) => harness.behavior.resolveAgentConfiguration(
      makePluginAgentConfigurationContext({ ...{ host: { id: "host-test" }, environment: { path: "/workspace" }, pluginMetadata: { enabled: true } }, origin: { kind: pluginId === null ? null : "fork", pluginId } }),
    );
    const ordinary = await resolve(null);
    const registered = harness.inspection.registrations.agentTools;
    deepEqual(ordinary.tools.map(tool => tool.name), registered.map(tool => tool.name));
    deepEqual(ordinary.skills, ["canvas"]);
    for (const origin of ["automations", "side-chat"]) {
      deepEqual(await resolve(origin), ordinary);
    }
    deepEqual(await resolve("imperium"), { tools: [], skills: [], instructions: null });
  } finally {
    await harness.lifecycle.dispose();
  }
});
