import { boundTaskInstructions, type ThreadTaskDeps } from "../../core/index.ts";

export const BASE_INSTRUCTIONS = 'When the user asks «покажи задачи» or asks to show a Taskboard kanban, call boards_list. For the requested board (or the only board), render ::taskboard{board="ID"} on its own line using its actual ID. If several boards match, ask which board. If there are none, say so.';

/** What the plugin contributes to one agent session: its tools and instructions, naming the thread's task when it has one. */
export function agentConfiguration(
  context: { thread: { id: string }; pluginMetadata: Readonly<Record<string, unknown>> },
  tools: readonly string[],
  deps: ThreadTaskDeps,
): { tools: string[]; skills: string[]; instructions: string } {
  const hasRun = typeof context.pluginMetadata.runId === "string";
  const bound = boundTaskInstructions({ threadId: context.thread.id, metadata: context.pluginMetadata }, deps);
  return { tools: hasRun ? [...tools, "finish_work"] : [...tools], skills: [], instructions: bound === null ? BASE_INSTRUCTIONS : BASE_INSTRUCTIONS + "\n\n" + bound };
}
