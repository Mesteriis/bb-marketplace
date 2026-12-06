// What the agent thread of a task's run is doing, shown beside the task. It only
// reads: it never moves a task, completes a run or changes a status. When the
// thread waits, a hint says the work may be ready for review; the decision stays
// with the owner.
import { DomainError } from "./errors.ts";
import type { BoardDeps } from "./board.ts";
import type { LifecycleStore } from "./ports.ts";

export const RUN_THREAD_STATES = ["working", "waiting", "failed", "archived", "unknown"] as const;
export type RunThreadState = (typeof RUN_THREAD_STATES)[number];

/** Reads a thread's host status; undefined when it cannot be determined. */
export interface ThreadStatusReader {
  status(threadId: string): Promise<{ status: string; archived: boolean } | undefined>;
}

export interface RunStatusDeps extends BoardDeps {
  lifecycle: LifecycleStore;
  threads: ThreadStatusReader;
}

export interface TaskRunStatus {
  taskId: string;
  runId: string;
  threadId: string;
  branchName: string | null;
  thread: RunThreadState;
  hint: string | null;
}

const READY_HINT = "The agent is idle: the work may be ready for your review. Taskboard changes nothing; completing the task is up to you.";

export function mapThreadStatus(status: string, archived: boolean): RunThreadState {
  if (archived) return "archived";
  // Queued to start and winding down are still the agent's turn, not a pause for the owner.
  if (status === "active" || status === "starting" || status === "pending" || status === "stopping") return "working";
  if (status === "idle") return "waiting";
  if (status === "error") return "failed";
  return "unknown";
}

/** The newest active run's thread state, or null when the task has no active run with a thread. */
export async function taskRunStatus(taskId: string, deps: RunStatusDeps): Promise<TaskRunStatus | null> {
  if (deps.store.getTask(taskId) === null) throw new DomainError("not_found", "Task not found");
  const runs = deps.lifecycle.listRunsForTask(taskId).filter((run) => run.state === "active" && run.threadId !== null);
  const run = runs.reduce<(typeof runs)[number] | undefined>((newest, candidate) => (newest === undefined || candidate.startedAtIso >= newest.startedAtIso ? candidate : newest), undefined);
  if (run === undefined || run.threadId === null) return null;
  let thread: RunThreadState = "unknown";
  try {
    const read = await deps.threads.status(run.threadId);
    if (read !== undefined) thread = mapThreadStatus(read.status, read.archived);
  } catch {
    // An unreachable host is shown as unknown, never as an error.
  }
  return { taskId, runId: run.id, threadId: run.threadId, branchName: run.branchName, thread, hint: thread === "waiting" ? READY_HINT : null };
}
