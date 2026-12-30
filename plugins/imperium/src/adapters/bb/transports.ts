// P3C-06: фаза `transports` участка транспортов — RPC панели, инструменты исполнителя и их выдача тредам.
import { registerAgentConfiguration } from "./agent-config.ts";
import { registerCodeGraphTool, type CodeGraphToolSource } from "./code-graph-tool.ts";
import { registerArchitectureTool } from "./architecture-tool.ts";
import { registerCli } from "./cli.ts";
import { registerChangeClassifyTool } from "./pipeline-change-tool.ts";
import { registerIdeaTool } from "./idea-tool.ts";
import { createCommandIds } from "./ids.ts";
import type { TransportRegistrationContext } from "./imperium-start.ts";
import type { ProjectsConnection, ReadSources } from "./rpc-auxiliary.ts";
import { registerRpc, type Prepared } from "./rpc.ts";
import { createThreadsAdapter } from "./threads.ts";
import { registerTools } from "./tools.ts";

export function registerTransports(
  context: TransportRegistrationContext, projects: ProjectsConnection, sources: ReadSources, host: Readonly<Record<string, Prepared>> & { "pipeline.run.pause": Prepared },
  graph?: CodeGraphToolSource,
): void {
  const { clock } = context;
  const ids = { now: clock.now, newCommandId: createCommandIds(clock.now) };
  registerRpc(context, projects, sources, host, ids);
  const threads = createThreadsAdapter(context.bb.sdk);
  registerTools(context, threads, ids);
  context.registerOptional("cli", () => registerCli(context, threads, sources, ids, host["pipeline.run.pause"]));
  const idea = context.registerOptional("idea", () => registerIdeaTool(context, threads, ids.newCommandId));
  const classify = context.registerOptional("classify", () => registerChangeClassifyTool(context));
  const architecture = context.registerOptional("architecture", () => registerArchitectureTool(context, threads, graph));
  let graphRegistered: boolean | undefined;
  if (graph) {
    const registerGraph = () => {
      graphRegistered ??= context.registerOptional("codeGraph", () => registerCodeGraphTool(context, threads, graph));
    };
    if (graph.onAvailable) graph.onAvailable(registerGraph);
    else registerGraph();
  }
  registerAgentConfiguration(context, { idea, classify, architecture, codeGraph: graph, codeGraphReady: () => graphRegistered === true });
}
