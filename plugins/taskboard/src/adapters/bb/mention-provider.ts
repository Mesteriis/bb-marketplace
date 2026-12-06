import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { resolveTaskMention, searchTaskMentions, type BoardDeps } from "../../core/index.ts";

/** @-mention of a task in the composer; the picked task's context is attached to the message. */
export function registerTaskMentionProvider(bb: BbPluginApi, deps: BoardDeps): void {
  bb.ui.registerMentionProvider({
    id: "task",
    label: "Tasks",
    triggers: ["@"],
    search: ({ query }) => searchTaskMentions(query, deps),
    resolve: (taskId) => resolveTaskMention(taskId, deps),
  });
}
