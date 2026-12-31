import { expect, test } from "vitest";
import { createFakePluginHost, makePluginAgentConfigurationContext } from "@get-bb/plugin-sdk/testing";
import plugin from "../server";

test("карточка Империума не получает вклад плагина, остальные треды сохраняют его", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-sidebar", agentSkillIds: ["plan-progress"] });
  try {
    await plugin(bb);
    const resolve = (pluginId: string | null) => harness.behavior.resolveAgentConfiguration(
      makePluginAgentConfigurationContext({ origin: { kind: pluginId === null ? null : "fork", pluginId } }),
    );
    const ordinary = await resolve(null);
    const registered = harness.inspection.registrations.agentTools;
    expect(ordinary.tools.map(tool => tool.name)).toEqual(registered.map(tool => tool.name));
    expect(ordinary.skills).toEqual(["plan-progress"]);
    for (const origin of ["automations", "side-chat"]) {
      expect(await resolve(origin)).toEqual(ordinary);
    }
    expect(await resolve("imperium")).toEqual({ tools: [], skills: [], instructions: null });
  } finally {
    await harness.lifecycle.dispose();
  }
});
