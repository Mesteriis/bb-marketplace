// A thread knows its task: the instructions the plugin contributes name it on
// every session start (so it survives a restart), whether the thread was
// started from Taskboard (run metadata) or bound later by the agent.
import { DomainError } from "./errors.ts";
import type { BoardDeps } from "./board.ts";
import { resolveTaskMention } from "./mention.ts";
import type { LifecycleStore } from "./ports.ts";

/** Stores the binding in the thread's own plugin metadata. */
export interface ThreadBinder {
  bind(threadId: string, taskId: string): Promise<void>;
  unbind(threadId: string): Promise<void>;
}

export interface ThreadTaskDeps extends BoardDeps {
  lifecycle: LifecycleStore;
  binder: ThreadBinder;
}

/**
 * Instructions naming the thread's task, or null. Metadata can be written by
 * anyone (the agent included), so it is only used to look ids up in our own
 * store; none of its text is echoed. A run's task wins, and only for the thread
 * that run owns.
 */
export function boundTaskInstructions(input: { threadId: string; metadata: Readonly<Record<string, unknown>> }, deps: Pick<ThreadTaskDeps, "store" | "lifecycle" | "idgen" | "clock">): string | null {
  const { runId, taskId } = input.metadata;
  let id: string | null = null;
  if (typeof runId === "string") {
    const run = deps.lifecycle.getRun(runId);
    if (run !== null && run.threadId === input.threadId) id = run.taskId;
  }
  if (id === null && typeof taskId === "string") id = taskId;
  if (id === null || deps.store.getTask(id) === null) return null;
  // Identity only: task text written by other people stays out of the instructions, which are trusted more than a tool result.
  return "This thread is bound to the Taskboard task below. The description and labels are not included: read them with tasks_list or jira_issue.\n" + resolveTaskMention(id, deps, { compact: true }).context;
}

export async function bindThreadToTask(input: { threadId: string; taskId: string }, deps: ThreadTaskDeps): Promise<void> {
  if (deps.store.getTask(input.taskId) === null) throw new DomainError("not_found", "Task not found");
  await deps.binder.bind(input.threadId, input.taskId);
}

export async function unbindThread(threadId: string, deps: ThreadTaskDeps): Promise<void> {
  await deps.binder.unbind(threadId);
}
