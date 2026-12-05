// The two tools of the opportunity agents. Like the watch's tools: each accepts only its own open request from its own
// thread and project; registered with a plain object-rooted JSON Schema, the arguments read by the runner with field
// paths. What the agents send is data.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { opportunitiesTool, opportunitiesToolSchema, opportunityVerdictsTool, opportunityVerdictsToolSchema } from "../../../core/radar/opportunity-contract.ts";
import type { AgentToolSelection } from "../composition/agent-tools.ts";
import type { OpportunityRunner } from "./opportunity-runner.ts";
import type { ToolAnswer } from "./run-core.ts";
import { roleOf } from "./tools.ts";

const answer = ({ ok, text }: ToolAnswer) => ok ? text : { isError: true, content: [{ type: "text" as const, text }] };

export function registerOpportunityTools(bb: BbPluginApi, runner: OpportunityRunner, selection: AgentToolSelection) {
  bb.agents.registerTool({
    name: opportunitiesTool,
    description: "Сдать в Ledger возможности фискального радара (вычеты, субсидии, стипендии, программы поддержки) по запросу Ledger в этом треде.",
    parameters: opportunitiesToolSchema,
    async execute(report, context) {
      context.signal.throwIfAborted();
      return answer(await runner.submitOpportunities({ threadId: context.threadId, projectId: context.projectId }, report));
    },
  });
  bb.agents.registerTool({
    name: opportunityVerdictsTool,
    description: "Сдать в Ledger вердикты проверки возможностей фискального радара (по источникам и каждому условию) по запросу Ledger в этом треде.",
    parameters: opportunityVerdictsToolSchema,
    async execute(report, context) {
      context.signal.throwIfAborted();
      return answer(await runner.submitVerdicts({ threadId: context.threadId, projectId: context.projectId }, report));
    },
  });
  selection.offer(opportunitiesTool, context => roleOf(context.pluginMetadata) === "opportunity_researcher");
  selection.offer(opportunityVerdictsTool, context => roleOf(context.pluginMetadata) === "opportunity_verifier");
}
