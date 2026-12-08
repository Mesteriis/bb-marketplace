import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

export async function assertAvailable(bb: BbPluginApi, threadId: string) {
  const { threads } = await bb.sdk.threads.experimental_listAncestors({
    threadIds: [threadId],
  });
  const owner = threads.find((t) => t.threadId === threadId);
  if (!owner) throw new Error("Тред недоступен.");
  const installed = await bb.sdk.plugins.list();
  if (!installed.plugins.some((p) => p.id === "ultragoal" && p.enabled)) return;
  for (const id of [threadId, ...owner.ancestorIds]) {
    const { goal } = await bb.sdk.plugins.callRpc({
      pluginId: "ultragoal",
      method: "getGoal",
      input: { threadId: id },
      outputSchema: z.object({
        goal: z.object({ status: z.string() }).nullable(),
      }),
    });
    if (goal && goal.status !== "complete")
      throw new Error(
        "Этот тред занят UltraGoal. Откройте цель в отдельном треде.",
      );
  }
}
