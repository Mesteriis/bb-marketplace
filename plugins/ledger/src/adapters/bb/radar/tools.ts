// The radar's two agent tools. Each accepts only its own open request from its own thread and project, within the
// request's lifetime. They are registered with a plain object-rooted JSON Schema (a zod union at the root reaches the
// model as an empty schema, and BB's own check answers only «Invalid input»): the runner reads the arguments itself,
// bounds sizes and counts with the strict schema and names the field of every error. What the agents send is data.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { findingsTool, findingsToolSchema, verdictsTool, verdictsToolSchema } from "../../../core/radar/contract.ts";
import type { AgentToolSelection } from "../composition/agent-tools.ts";
import type { RadarRunner, ToolAnswer } from "./runner.ts";

const answer = ({ ok, text }: ToolAnswer) => ok ? text : { isError: true, content: [{ type: "text" as const, text }] };
/** The role a thread was spawned for (its plugin metadata — untrusted, it only decides which tool is offered). */
export const roleOf = (metadata: { readonly [key: string]: unknown }) => {
  const radar = metadata.radar;
  return radar && typeof radar === "object" && "role" in radar ? (radar as { role: unknown }).role : null;
};

export function registerRadarTools(bb: BbPluginApi, runner: RadarRunner, selection: AgentToolSelection) {
  bb.agents.registerTool({
    name: findingsTool,
    description: "Сдать в Ledger находки фискального радара (изменения законодательства) по запросу Ledger в этом треде.",
    parameters: findingsToolSchema,
    async execute(report, context) {
      context.signal.throwIfAborted();
      return answer(await runner.submitFindings({ threadId: context.threadId, projectId: context.projectId }, report));
    },
  });
  bb.agents.registerTool({
    name: verdictsTool,
    description: "Сдать в Ledger вердикты проверки находок фискального радара по запросу Ledger в этом треде.",
    parameters: verdictsToolSchema,
    async execute(report, context) {
      context.signal.throwIfAborted();
      return answer(await runner.submitVerdicts({ threadId: context.threadId, projectId: context.projectId }, report));
    },
  });
  selection.offer(findingsTool, context => roleOf(context.pluginMetadata) === "researcher");
  selection.offer(verdictsTool, context => roleOf(context.pluginMetadata) === "verifier");
}
