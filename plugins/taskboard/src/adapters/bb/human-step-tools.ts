import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { idSchema, requestHumanStep, type HumanStepDeps, type ThreadMessenger } from "../../core/index.ts";

/** Wakes an idle thread (or queues behind a running turn) with agent-only text. */
export function createThreadMessenger(bb: BbPluginApi): ThreadMessenger {
  return {
    async send(threadId, text) {
      await bb.sdk.threads.send({ threadId, mode: "queue-if-active", input: [{ type: "text", text, visibility: "agent-only", mentions: [] }] });
    },
  };
}

const parameters = z.object({ boardId: idSchema, title: z.string().min(1).max(500), instruction: z.string().min(1).max(4000) }).strict();

/** Lets an agent ask the owner to do a step and go quiet until the owner marks it done. */
export function registerHumanStepTools(bb: BbPluginApi, deps: HumanStepDeps): string[] {
  bb.agents.registerTool({
    name: "human_step_request",
    description:
      "Ask the owner to do a step you cannot do yourself (boardId from boards_list; a local board). It becomes a local task labelled \"waiting for you\", linked to THIS thread. Stop working on it afterwards: when the owner marks the step done in Taskboard, you receive a message in this thread and can continue. Nothing is sent to any outside system.",
    parameters,
    async execute(input, ctx) {
      try {
        const task = requestHumanStep({ ...parameters.parse(input), threadId: ctx.threadId }, deps);
        return JSON.stringify({ taskId: task.id, note: "The owner was asked. Stop here; a message in this thread will tell you when the step is done." });
      } catch (error) {
        return { content: [{ type: "text" as const, text: error instanceof Error ? error.message : "human_step_request failed" }], isError: true };
      }
    },
  });
  return ["human_step_request"];
}
