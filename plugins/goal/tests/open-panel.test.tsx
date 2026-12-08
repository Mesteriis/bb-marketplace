// @vitest-environment jsdom
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { expect, it } from "vitest";
import plugin from "../server";

it("opens the brief only in the calling thread pane without creating a goal or reviewer", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-goal" });
  try {
    plugin(bb);
    await harness.behavior.callAgentTool("goal_open", {}, {
      threadId: "A",
      projectId: "P",
    });
    const signals = harness.inspection.realtimeSignals;
    expect(signals).toHaveLength(1);
    const app = await loadPluginApp(() => import("../app"));
    const row = app.threadHeaderRows.find((r) => r.id === "goal-open");
    expect(row).toBeDefined();
    for (const threadId of ["B", "A"]) {
      const pane = renderSlot(row!, {
        threadId,
        projectId: "P",
        environment: null,
      });
      try {
        await pane.emitRealtime(signals[0]!.channel, signals[0]!.payload);
        const calls = pane.experimental_panelCalls;
        if (threadId === "A") {
          expect(calls).toHaveLength(1);
          expect(calls[0]).toMatchObject({
            method: "openTab",
            options: { tab: { id: "brief", availability: "action" } },
          });
        } else {
          expect(calls).toHaveLength(0);
        }
        expect(pane.rpcCalls).toHaveLength(0);
      } finally {
        pane.unmount();
      }
    }
    const brief = await harness.behavior.callAgentTool("goal_brief", {}, {
      threadId: "A",
    });
    expect(brief).toBe("null");
    expect(harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(0);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("rejects a caller-supplied thread or a missing runtime thread", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-goal" });
  try {
    plugin(bb);
    await expect(
      harness.behavior.callAgentTool("goal_open", { threadId: "B" }, { threadId: "A" }),
    ).rejects.toThrow(/arguments are invalid/);
    await expect(
      harness.behavior.callAgentTool("goal_open", {}, { threadId: "" }),
    ).rejects.toThrow(/нужен тред/);
    expect(harness.inspection.realtimeSignals).toHaveLength(0);
  } finally {
    await harness.lifecycle.dispose();
  }
});
