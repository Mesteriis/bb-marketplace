import { describe, expect, it } from "vitest";
import { createBoard, createTask } from "./board.ts";
import { mapThreadStatus, taskRunStatus, type RunStatusDeps } from "./run-status.ts";
import type { TaskRun } from "./lifecycle.ts";
import { createFakeLifecycleStore, createFakeStore, createFakeId, createFakeClock } from "./testing/fakes.ts";

function setup(status: string = "idle", archived = false) {
  const deps: RunStatusDeps = {
    store: createFakeStore(), lifecycle: createFakeLifecycleStore(), idgen: createFakeId(), clock: createFakeClock(),
    threads: { status: async () => { if (status === "throw") throw new Error("host down"); return status === "missing" ? undefined : { status, archived }; } },
  };
  const board = createBoard("Work", deps);
  const task = createTask({ boardId: board.id, title: "Fix login" }, deps);
  const run = (over: Partial<TaskRun> = {}): TaskRun => ({ id: "r1", taskId: task.id, projectId: "p", environmentId: null, threadId: "th1", branchName: "feat-1", startStatusId: "c1", nextStatusId: "c2", state: "active", startedAtIso: "x", completedAtIso: null, durationSeconds: null, deliveredSummary: null, ...over });
  return { deps, task, run };
}

describe("mapThreadStatus", () => {
  it.each([["active", "working"], ["starting", "working"], ["pending", "working"], ["stopping", "working"], ["idle", "waiting"], ["error", "failed"]])("%s -> %s", (status, expected) => {
    expect(mapThreadStatus(status, false)).toBe(expected);
  });
  it("an archived thread is archived whatever its status, and an unknown status is unknown", () => {
    expect(mapThreadStatus("active", true)).toBe("archived");
    expect(mapThreadStatus("surprise", false)).toBe("unknown");
  });
});

describe("taskRunStatus", () => {
  it("reports the thread of the task's active run, with a hint but no action when it waits", async () => {
    const { deps, task, run } = setup("idle");
    deps.lifecycle.saveRun(run());
    expect(await taskRunStatus(task.id, deps)).toEqual({ taskId: task.id, runId: "r1", threadId: "th1", branchName: "feat-1", thread: "waiting", hint: "The agent is idle: the work may be ready for your review. Taskboard changes nothing; completing the task is up to you." });
    expect(deps.store.getTask(task.id)!.status).toBe(task.status);
    expect(deps.lifecycle.getRun("r1")!.state).toBe("active");
  });

  it.each(["pending", "stopping", "starting"])("gives no review hint for a thread that is %s", async (status) => {
    const { deps, task, run } = setup(status);
    deps.lifecycle.saveRun(run());
    expect(await taskRunStatus(task.id, deps)).toMatchObject({ thread: "working", hint: null });
  });

  it("gives no hint while the agent works or after a failure, and says failed", async () => {
    const working = setup("active");
    working.deps.lifecycle.saveRun(working.run());
    expect(await taskRunStatus(working.task.id, working.deps)).toMatchObject({ thread: "working", hint: null });
    const failed = setup("error");
    failed.deps.lifecycle.saveRun(failed.run());
    expect(await taskRunStatus(failed.task.id, failed.deps)).toMatchObject({ thread: "failed", hint: null });
  });

  it("is unknown when the host cannot say, never throws", async () => {
    const lost = setup("missing");
    lost.deps.lifecycle.saveRun(lost.run());
    expect(await taskRunStatus(lost.task.id, lost.deps)).toMatchObject({ thread: "unknown", hint: null });
    const down = setup("throw");
    down.deps.lifecycle.saveRun(down.run());
    expect(await taskRunStatus(down.task.id, down.deps)).toMatchObject({ thread: "unknown" });
  });

  it("is null for a task with no run, a finished run, or a run without a thread", async () => {
    const none = setup();
    expect(await taskRunStatus(none.task.id, none.deps)).toBeNull();
    none.deps.lifecycle.saveRun(none.run({ state: "completed" }));
    expect(await taskRunStatus(none.task.id, none.deps)).toBeNull();
    const threadless = setup();
    threadless.deps.lifecycle.saveRun(threadless.run({ threadId: null, state: "provisioning" }));
    expect(await taskRunStatus(threadless.task.id, threadless.deps)).toBeNull();
    await expect(taskRunStatus("nope", none.deps)).rejects.toMatchObject({ kind: "not_found" });
  });

  it("uses the newest active run", async () => {
    const { deps, task, run } = setup("idle");
    deps.lifecycle.saveRun(run({ id: "old", threadId: "th-old", state: "failed" }));
    deps.lifecycle.saveRun(run({ id: "new", threadId: "th-new", startedAtIso: "z" }));
    expect(await taskRunStatus(task.id, deps)).toMatchObject({ runId: "new", threadId: "th-new" });
  });
});
