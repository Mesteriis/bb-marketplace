import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { bindThreadToTask, idSchema, unbindThread, type ThreadBinder, type ThreadTaskDeps } from "../../core/index.ts";

/** Keeps the binding in this plugin's metadata of the thread. */
export function createThreadBinder(bb: BbPluginApi): ThreadBinder {
  return {
    async bind(threadId, taskId) { await bb.sdk.threads.updatePluginMetadata({ threadId, pluginId: bb.pluginId, set: { taskId } }); },
    async unbind(threadId) { await bb.sdk.threads.updatePluginMetadata({ threadId, pluginId: bb.pluginId, remove: ["taskId"] }); },
  };
}

const bindSchema = z.object({ taskId: idSchema }).strict();
const unbindSchema = z.object({}).strict();

/** Lets an agent tie its own thread to a task (or untie it). Local metadata only: nothing leaves the machine. */
export function registerThreadBindingTools(bb: BbPluginApi, deps: ThreadTaskDeps): string[] {
  const fail = (error: unknown, fallback: string) => ({ content: [{ type: "text" as const, text: error instanceof Error ? error.message : fallback }], isError: true });
  bb.agents.registerTool({
    name: "task_bind",
    description: "Bind THIS thread to a Taskboard task (taskId from tasks_list): from the next session start the thread's instructions describe the task, so it is remembered after a restart. Replaces an earlier binding of this thread. Changes only this thread's local metadata.",
    parameters: bindSchema,
    async execute(input, ctx) {
      try {
        const { taskId } = bindSchema.parse(input);
        await bindThreadToTask({ threadId: ctx.threadId, taskId }, deps);
        return "This thread is bound to the task. Its instructions will describe it when the session next starts or resumes.";
      } catch (error) { return fail(error, "task_bind failed"); }
    },
  });
  bb.agents.registerTool({
    name: "task_unbind",
    description: "Remove this thread's Taskboard task binding. A thread started from Taskboard with Take into work keeps its task.",
    parameters: unbindSchema,
    async execute(input, ctx) {
      try {
        unbindSchema.parse(input);
        await unbindThread(ctx.threadId, deps);
        return "This thread's task binding was removed.";
      } catch (error) { return fail(error, "task_unbind failed"); }
    },
  });
  return ["task_bind", "task_unbind"];
}
