import { deepEqual } from "node:assert/strict";
import { test } from "node:test";
import { createFakePluginHost, makePluginAgentConfigurationContext } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";

test("карточка Империума не получает вклад плагина, остальные треды сохраняют его", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger", agentSkillIds: [] });
  try {
    await plugin(bb);
    const resolve = (pluginId: string | null) => harness.behavior.resolveAgentConfiguration(
      makePluginAgentConfigurationContext({ origin: { kind: pluginId === null ? null : "fork", pluginId } }),
    );
    const ordinary = await resolve(null);
    const registered = harness.inspection.registrations.agentTools.filter(({ name }) => name === "ledger_expense_telegram_result");
    deepEqual(ordinary.tools.map(tool => tool.name), registered.map(tool => tool.name));
    deepEqual(ordinary.skills, []);
    for (const origin of ["automations", "side-chat"]) {
      deepEqual(await resolve(origin), ordinary);
    }
    deepEqual(await resolve("imperium"), { tools: [], skills: [], instructions: null });
  } finally {
    await harness.lifecycle.dispose();
  }
});
