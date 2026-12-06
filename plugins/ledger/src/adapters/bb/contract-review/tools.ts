// The two agent tools of the contract review, registered with object-rooted JSON Schemas; the runner reads the arguments
// itself and accepts a call only for its own open request, from its own thread and project. What an agent sends is data.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { assessmentTool, assessmentToolSchema, reviewTool, reviewToolSchema } from "../../../core/contract-review/contract.ts";
import { metadataRole, toolResult } from "../agent-run/spawn.ts";
import type { AgentToolSelection } from "../composition/agent-tools.ts";
import type { ReviewRunner } from "./runner.ts";

export function registerReviewTools(bb: BbPluginApi, runner: ReviewRunner, selection: AgentToolSelection) {
  bb.agents.registerTool({
    name: assessmentTool,
    description: "Сдать в Ledger юридическую оценку договора по запросу Ledger в этом треде.",
    parameters: assessmentToolSchema,
    async execute(input, context) {
      context.signal.throwIfAborted();
      return toolResult(await runner.submitAssessment({ threadId: context.threadId, projectId: context.projectId }, input));
    },
  });
  bb.agents.registerTool({
    name: reviewTool,
    description: "Сдать в Ledger вердикты независимой проверки оценки договора по запросу Ledger в этом треде.",
    parameters: reviewToolSchema,
    async execute(input, context) {
      context.signal.throwIfAborted();
      return toolResult(await runner.submitReview({ threadId: context.threadId, projectId: context.projectId }, input));
    },
  });
  selection.offer(assessmentTool, context => metadataRole(context.pluginMetadata, "contractReview") === "assessor");
  selection.offer(reviewTool, context => metadataRole(context.pluginMetadata, "contractReview") === "reviewer");
}
