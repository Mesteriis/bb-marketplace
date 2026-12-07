// The two agent tools of the quick actions, registered with object-rooted JSON Schemas; the runner reads the arguments
// itself and accepts a call only for its own open request, from its own thread and project. What an agent sends is data.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { packageReviewTool, packageReviewToolSchema, packageTool, packageToolSchema } from "../../../core/contract-review/package.ts";
import { metadataRole, toolResult } from "../agent-run/spawn.ts";
import type { AgentToolSelection } from "../composition/agent-tools.ts";
import type { ActionRunner } from "./runner.ts";

export function registerActionTools(bb: BbPluginApi, runner: ActionRunner, selection: AgentToolSelection) {
  bb.agents.registerTool({
    name: packageTool,
    description: "Сдать в Ledger комплект документов по договору (черновики) по запросу Ledger в этом треде.",
    parameters: packageToolSchema,
    async execute(input, context) {
      context.signal.throwIfAborted();
      return toolResult(await runner.submitPackage({ threadId: context.threadId, projectId: context.projectId }, input));
    },
  });
  bb.agents.registerTool({
    name: packageReviewTool,
    description: "Сдать в Ledger вердикты независимой проверки комплекта документов по запросу Ledger в этом треде.",
    parameters: packageReviewToolSchema,
    async execute(input, context) {
      context.signal.throwIfAborted();
      return toolResult(await runner.submitReview({ threadId: context.threadId, projectId: context.projectId }, input));
    },
  });
  selection.offer(packageTool, context => metadataRole(context.pluginMetadata, "contractAction") === "drafter");
  selection.offer(packageReviewTool, context => metadataRole(context.pluginMetadata, "contractAction") === "reviewer");
}
