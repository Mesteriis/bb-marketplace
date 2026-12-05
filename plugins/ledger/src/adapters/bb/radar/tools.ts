// The radar's two agent tools. Each accepts only its own open request from its own thread and project, within the
// request's lifetime; the strict zod schemas bound sizes and counts. What the agents send is data for Ledger.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { findingsReport, findingsTool, verdictsReport, verdictsTool } from "../../../core/radar/contract.ts";
import type { AgentToolSelection } from "../composition/agent-tools.ts";
import type { RadarRunner, ToolAnswer } from "./runner.ts";

const answer = ({ ok, text }: ToolAnswer) => ok ? text : { isError: true, content: [{ type: "text" as const, text }] };
/** The role a thread was spawned for (its plugin metadata — untrusted, it only decides which tool is offered). */
const roleOf = (metadata: { readonly [key: string]: unknown }) => {
  const radar = metadata.radar;
  return radar && typeof radar === "object" && "role" in radar ? (radar as { role: unknown }).role : null;
};

export function registerRadarTools(bb: BbPluginApi, runner: RadarRunner, selection: AgentToolSelection) {
  bb.agents.registerTool({
    name: findingsTool,
    description: "Сдать в Ledger находки фискального радара (изменения законодательства) по запросу Ledger в этом треде.",
    parameters: findingsReport,
    async execute(report, context) {
      context.signal.throwIfAborted();
      return answer(await runner.submitFindings({ threadId: context.threadId, projectId: context.projectId }, report));
    },
  });
  bb.agents.registerTool({
    name: verdictsTool,
    description: "Сдать в Ledger вердикты проверки находок фискального радара по запросу Ledger в этом треде.",
    parameters: verdictsReport,
    async execute(report, context) {
      context.signal.throwIfAborted();
      return answer(await runner.submitVerdicts({ threadId: context.threadId, projectId: context.projectId }, report));
    },
  });
  selection.offer(findingsTool, context => roleOf(context.pluginMetadata) === "researcher");
  selection.offer(verdictsTool, context => roleOf(context.pluginMetadata) === "verifier");
}
