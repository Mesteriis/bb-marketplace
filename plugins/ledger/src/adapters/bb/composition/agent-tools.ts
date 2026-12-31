// The plugin's one `bb.agents.configure` (BB allows exactly one per load): each module offers its registered tools
// and says for which threads; the selection is read at every session start.
import type { BbPluginApi, PluginAgentConfigurationContext } from "@get-bb/plugin-sdk";

export type AgentToolSelection = { offer(name: string, when?: (context: PluginAgentConfigurationContext) => boolean): void };

export function agentToolSelection(bb: BbPluginApi): AgentToolSelection {
  const offers: { name: string; when: (context: PluginAgentConfigurationContext) => boolean }[] = [];
  bb.agents.configure((context) => {
    if (context.origin.pluginId === "imperium") return { tools: [], skills: [] };
    return { tools: offers.filter(row => row.when(context)).map(row => row.name), skills: [] };
  });
  return { offer: (name, when = () => true) => { offers.push({ name, when }); } };
}
