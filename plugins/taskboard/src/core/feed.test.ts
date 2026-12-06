import { describe, expect, it } from "vitest";
import { createBoard, createTask } from "./board.ts";
import { buildFeed, getFeed, markFeedSeen, type FeedDeps } from "./feed.ts";
import type { JiraFields, Task } from "./model.ts";
import { createFakeClock, createFakeId, createFakeStateStore, createFakeStore } from "./testing/fakes.ts";

const NOW = "2026-06-10T12:00:00.000Z";
const fields = (dueDate: string | null): JiraFields => ({ priority: null, dueDate, parent: null, subtaskCount: null, linkCount: null, estimateSeconds: null, remainingSeconds: null, fixVersions: [] });
const jira = (id: string, over: Partial<Task> = {}): Task => ({ id, boardId: "b", title: "Task " + id, description: "", status: "c1", origin: "jira", originKey: "B-" + id, originUrl: null, labels: [], createdAt: "2026-06-01T00:00:00.000Z", updatedAt: "x", sortOrder: 0, inScope: true, jiraFields: fields(null), ...over });

describe("buildFeed", () => {
  it("lists overdue first, then due soon within 2 days, then new assignments", () => {
    const tasks = [
      jira("new", { createdAt: "2026-06-09T00:00:00.000Z" }),
      jira("soon", { jiraFields: fields("2026-06-12") }),
      jira("late", { jiraFields: fields("2026-06-08") }),
      jira("today", { jiraFields: fields("2026-06-10") }),
      jira("far", { jiraFields: fields("2026-06-13") }),
    ];
    const feed = buildFeed({ tasks, doneStatusIds: new Set(), nowIso: NOW, seenAtIso: "2026-06-05T00:00:00.000Z" });
    expect(feed.map((item) => [item.kind, item.taskId])).toEqual([["overdue", "late"], ["due_soon", "today"], ["due_soon", "soon"], ["new_assignment", "new"]]);
    expect(feed[0]).toEqual({ kind: "overdue", taskId: "late", boardId: "b", key: "B-late", title: "Task late", dueDate: "2026-06-08", atIso: null });
    expect(feed[3]).toEqual({ kind: "new_assignment", taskId: "new", boardId: "b", key: "B-new", title: "Task new", dueDate: null, atIso: "2026-06-09T00:00:00.000Z" });
  });

  it("leaves out tasks in a done column, out-of-scope tasks and local tasks", () => {
    const tasks = [
      jira("done", { jiraFields: fields("2026-06-01"), status: "cdone" }),
      jira("hidden", { jiraFields: fields("2026-06-01"), inScope: false }),
      jira("local", { jiraFields: fields("2026-06-01"), origin: "local", originKey: null }),
      jira("legacy", { jiraFields: undefined }),
    ];
    expect(buildFeed({ tasks, doneStatusIds: new Set(["cdone"]), nowIso: NOW, seenAtIso: "2026-06-05T00:00:00.000Z" })).toEqual([]);
  });

  it("a new assignment is one created after the last look; none on the very first look", () => {
    const tasks = [jira("a", { createdAt: "2026-06-05T00:00:00.000Z" }), jira("b", { createdAt: "2026-06-05T00:00:00.001Z" })];
    expect(buildFeed({ tasks, doneStatusIds: new Set(), nowIso: NOW, seenAtIso: "2026-06-05T00:00:00.000Z" }).map((item) => item.taskId)).toEqual(["b"]);
    expect(buildFeed({ tasks, doneStatusIds: new Set(), nowIso: NOW, seenAtIso: null })).toEqual([]);
  });

  it("ignores a malformed due date and uses the UTC day boundary", () => {
    const tasks = [jira("bad", { jiraFields: { ...fields(null), dueDate: "soon" as never } }), jira("edge", { jiraFields: fields("2026-06-09") })];
    expect(buildFeed({ tasks, doneStatusIds: new Set(), nowIso: "2026-06-10T00:00:00.000Z", seenAtIso: null }).map((item) => [item.kind, item.taskId])).toEqual([["overdue", "edge"]]);
  });
});

function setup() {
  const clock = createFakeClock(new Date(NOW));
  const deps: FeedDeps = { store: createFakeStore(), idgen: createFakeId(), clock, state: createFakeStateStore() };
  const board = createBoard("Work", deps);
  deps.store.saveBoard({ id: board.id, name: "Work", connectionId: "conn" });
  return { deps, board, clock };
}

describe("getFeed and markFeedSeen", () => {
  it("the first look starts the clock: nothing is new, then later imports are", () => {
    const { deps, board, clock } = setup();
    const old = createTask({ boardId: board.id, title: "Old" }, deps);
    deps.store.saveTask({ ...old, origin: "jira", originKey: "B-1", createdAt: "2026-06-01T00:00:00.000Z" });
    expect(getFeed(deps)).toEqual([]);
    expect(deps.state.get("feed.seenAt")).toBe(NOW);
    clock.advance(3_600_000);
    const fresh = createTask({ boardId: board.id, title: "Fresh" }, deps);
    deps.store.saveTask({ ...fresh, origin: "jira", originKey: "B-2" });
    expect(getFeed(deps).map((item) => [item.kind, item.key])).toEqual([["new_assignment", "B-2"]]);
    markFeedSeen(deps);
    expect(getFeed(deps)).toEqual([]);
  });

  it("looks at every board and treats the last column as done", () => {
    const { deps, board } = setup();
    deps.state.set("feed.seenAt", "2026-06-05T00:00:00.000Z");
    const overdue = createTask({ boardId: board.id, title: "Late", status: board.columns[0]!.id }, deps);
    deps.store.saveTask({ ...overdue, origin: "jira", originKey: "B-1", createdAt: "2026-06-01T00:00:00.000Z", jiraFields: fields("2026-06-01") });
    const finished = createTask({ boardId: board.id, title: "Finished", status: board.columns[2]!.id }, deps);
    deps.store.saveTask({ ...finished, origin: "jira", originKey: "B-2", createdAt: "2026-06-01T00:00:00.000Z", jiraFields: fields("2026-06-01") });
    expect(getFeed(deps).map((item) => item.key)).toEqual(["B-1"]);
  });
});
