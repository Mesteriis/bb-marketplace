import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { agentCreateTask, agentMoveTask, agentUpdateTask, taskCreateInputSchema, taskMoveInputSchema, taskUpdateInputSchema, type BoardDeps } from "../../core/index.ts";

/** Agent tools for local tasks. Jira boards and tasks are refused by the core. */
export function registerTaskTools(bb: BbPluginApi, deps: BoardDeps): string[] {
  function register<S extends z.ZodType>(name: string, description: string, parameters: S, invoke: (input: z.infer<S>) => unknown) {
    bb.agents.registerTool({ name, description, parameters, async execute(input) {
      try { return JSON.stringify({ task: invoke(parameters.parse(input)) }); }
      catch (error) { return { content: [{ type: "text", text: error instanceof Error ? error.message : name + " failed" }], isError: true }; }
    } });
  }
  register("task_create", "Create a task on a LOCAL Taskboard board (boardId from boards_list; Jira boards are refused). Use it to record a found bug or postponed work. status is optional: a column id or column name (an exact id wins over a name), default the first column.", taskCreateInputSchema, (input) => agentCreateTask(input, deps));
  register("task_update", "Change the title and/or description of a LOCAL task. Imported Jira tasks are read-only and are refused.", taskUpdateInputSchema, (input) => agentUpdateTask(input, deps));
  register("task_move", "Move a LOCAL task to another column: status is a column id or a column name (an exact id wins over a name; tasks_list shows the columns). Jira tasks are refused.", taskMoveInputSchema, (input) => agentMoveTask(input, deps));
  return ["task_create", "task_update", "task_move"];
}
