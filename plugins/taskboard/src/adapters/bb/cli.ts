import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { runTaskboardCli, type CliDeps } from "../../core/index.ts";

/** `bb taskboard`: read boards and tasks, move local tasks. Nothing is sent to Jira from here. */
export function registerTaskboardCli(bb: BbPluginApi, deps: CliDeps): void {
  bb.cli.register({
    name: "taskboard",
    summary: "Read Taskboard boards and tasks, move local tasks",
    commands: [
      { name: "list", summary: "List boards, or the tasks of one board", usage: "bb taskboard list [board]" },
      { name: "show", summary: "Show one task", usage: "bb taskboard show <taskId>" },
      { name: "move", summary: "Move a local task to a column (never a Jira task)", usage: "bb taskboard move <taskId> <column>" },
      { name: "worklogs", summary: "List the time recorded through Taskboard for a task", usage: "bb taskboard worklogs <taskId>" },
    ],
    async run(argv) {
      return runTaskboardCli(argv, deps);
    },
  });
}
