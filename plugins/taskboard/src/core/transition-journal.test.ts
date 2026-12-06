import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createBoard, createTask } from "./board.ts";
import { createConnection } from "./connections.ts";
import type { FetchLike } from "./jira.ts";
import { applyTransition, moveTask, type SyncDeps } from "./sync.ts";
import { createFakeClock, createFakeCredentials, createFakeId, createFakeStore, createFakeWriteLog } from "./testing/fakes.ts";

const hash = (taskId: string) => createHash("sha256").update(JSON.stringify({ taskId, issueKey: "B-1", transitionId: "31", toName: "Done" })).digest("hex");

function setup(postStatus = 204) {
  const posts: string[] = [];
  const fetchFn: FetchLike = async (url, init) => {
    if ((init.method ?? "GET") === "POST") { posts.push(String(init.body)); return new Response(null, { status: postStatus }); }
    if (url.includes("/transitions")) return new Response(JSON.stringify({ transitions: [{ id: "31", name: "Finish", to: { name: "Done", id: "5" } }] }));
    throw new Error("unexpected " + url);
  };
  const log = createFakeWriteLog();
  const deps: SyncDeps = { store: createFakeStore(), credentials: createFakeCredentials(), idgen: createFakeId(), clock: createFakeClock(), fetchFn, writeLog: log };
  const connection = createConnection({ name: "J", edition: "server", baseUrl: "https://jira.example.com", projectKey: "B", jql: "", credential: "tok" }, deps);
  const board = createBoard("Work", deps);
  deps.store.saveBoard({ id: board.id, name: "Work", connectionId: connection.id });
  const task = createTask({ boardId: board.id, title: "Fix login" }, deps);
  deps.store.saveTask({ ...task, origin: "jira", originKey: "B-1" });
  return { deps, posts, log, task };
}

describe("status changes outside the approval form are journaled", () => {
  it("applyTransition (panel RPC) records a submitted change with path panel_or_rpc", async () => {
    const { deps, posts, log, task } = setup();
    await applyTransition(deps.store.getBoard(task.boardId)!.connectionId!, "B-1", "31", deps);
    expect(posts).toEqual(['{"transition":{"id":"31"}}']);
    expect(log.entries).toEqual([{ id: expect.any(String), atIso: "2026-01-01T00:00:00.000Z", taskId: task.id, kind: "jira_transition", draftId: task.id, contentHash: hash(task.id), length: 4, outcome: "submitted", path: "panel_or_rpc", remoteId: null }]);
  });

  it("a refusal by Jira is journaled as failed and a task move by column name as submitted", async () => {
    const refused = setup(400);
    await expect(applyTransition(refused.deps.store.getBoard(refused.task.boardId)!.connectionId!, "B-1", "31", refused.deps)).rejects.toMatchObject({ kind: "invalid" });
    expect(refused.log.entries.map((entry) => [entry.outcome, entry.path])).toEqual([["failed", "panel_or_rpc"]]);
    const moved = setup();
    const done = moved.deps.store.listColumns(moved.task.boardId).find((column) => column.name === "Done")!;
    await moveTask(moved.task.id, done.id, moved.deps);
    expect(moved.log.entries.map((entry) => [entry.kind, entry.outcome, entry.path, entry.contentHash])).toEqual([["jira_transition", "submitted", "panel_or_rpc", hash(moved.task.id)]]);
  });

  it("a local task move writes nothing to Jira and nothing to the journal", async () => {
    const { deps, posts, log } = setup();
    const board = createBoard("Home", deps);
    const task = createTask({ boardId: board.id, title: "L" }, deps);
    const column = deps.store.listColumns(board.id)[1]!;
    await moveTask(task.id, column.id, deps);
    expect(posts).toEqual([]);
    expect(log.entries).toEqual([]);
  });
});
