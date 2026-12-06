// Wiring tests: the dependencies are built by composeDeps exactly as in the
// server, with no injected fetch. Only the global fetch is replaced, to see
// that the request really leaves and that the journal records the right outcome.
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  applyTransition, completeRun, takeIntoWork, createBoard, createConnection, createTask, moveTask, performApprovedTransition, postApprovedComment, postApprovedWorklog,
  prepareComment, prepareWorklog, proposeTransition, submitManualTimeEntry, worklogContentHash,
} from "../../core/index.ts";
import { createFakeProjects, createFakeRunSpawner } from "../../core/testing/fakes.ts";
import { composeDeps } from "./compose.ts";
import { generateVaultKey } from "./credential-store.ts";
import { MIGRATIONS } from "./sqlite-store.ts";

type Sent = { method: string; url: string; body: string };
const originalFetch = globalThis.fetch;
let sent: Sent[];
let postStatus: number;

beforeEach(() => {
  sent = [];
  postStatus = 200;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    sent.push({ method, url, body: String(init?.body ?? "") });
    if (method === "GET" && url.includes("/transitions")) return new Response(JSON.stringify({ transitions: [{ id: "31", name: "Finish", to: { name: "Done", id: "5" } }] }));
    if (method === "POST" && url.endsWith("/comment")) return new Response(JSON.stringify({ id: "900" }), { status: postStatus });
    if (method === "POST" && url.endsWith("/worklog")) return new Response(JSON.stringify({ id: "77" }), { status: postStatus });
    if (method === "POST" && url.endsWith("/transitions")) return new Response(null, { status: postStatus === 200 ? 204 : postStatus });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
});
const opened: Database.Database[] = [];
afterEach(() => { globalThis.fetch = originalFetch; for (const db of opened.splice(0)) db.close(); });

function service() {
  const db = new Database(":memory:");
  opened.push(db);
  for (const migration of MIGRATIONS) db.exec(migration);
  const deps = composeDeps({ hosts: { experimental_client: () => ({}) } } as unknown as BbPluginApi, db, generateVaultKey());
  const connection = createConnection({ name: "J", edition: "server", baseUrl: "https://jira.example.com", projectKey: "B", jql: "", credential: "synthetic-token" }, deps.connectionDeps);
  const board = createBoard("Work", deps.boardDeps);
  deps.store.saveBoard({ id: board.id, name: "Work", connectionId: connection.id });
  const task = createTask({ boardId: board.id, title: "Fix login" }, deps.boardDeps);
  deps.store.saveTask({ ...task, origin: "jira", originKey: "B-1" });
  const posts = () => sent.filter((request) => request.method === "POST");
  const journal = () => deps.writeLog.listByTask(task.id).map((entry) => [entry.kind, entry.outcome, entry.path]);
  return { deps, task, board, posts, journal };
}

describe("a comment from the approval form", () => {
  it("is sent with the global fetch and journaled as submitted", async () => {
    const { deps, task, posts, journal } = service();
    const draft = prepareComment({ taskId: task.id, draftId: "d1", body: "Retest", threadId: "th1" }, deps.commentDeps);
    await postApprovedComment({ draftId: draft.id, hash: draft.hash }, deps.commentDeps);
    expect(posts().map((request) => [request.url, request.body])).toEqual([["https://jira.example.com/rest/api/2/issue/B-1/comment", '{"body":"Retest"}']]);
    expect(journal()).toEqual([["jira_comment", "submitted", "form"]]);
  });

  it("a refusal by Jira is journaled as failed", async () => {
    const { deps, task, journal } = service();
    postStatus = 400;
    const draft = prepareComment({ taskId: task.id, draftId: "d1", body: "Retest", threadId: "th1" }, deps.commentDeps);
    await expect(postApprovedComment({ draftId: draft.id, hash: draft.hash }, deps.commentDeps)).rejects.toMatchObject({ kind: "invalid" });
    expect(journal()).toEqual([["jira_comment", "failed", "form"]]);
  });
});

describe("a worklog", () => {
  it("from the approval form (agent entry) is sent and journaled with path form", async () => {
    const { deps, task, posts, journal } = service();
    const entry = prepareWorklog({ taskId: task.id, durationSeconds: 1800, comment: "Investigated" }, deps.lifecycleDeps, { origin: "agent", threadId: "th1" });
    await postApprovedWorklog({ entryId: entry.id, hash: worklogContentHash(entry) }, deps.worklogDeps);
    expect(posts().map((request) => request.url)).toEqual(["https://jira.example.com/rest/api/2/issue/B-1/worklog"]);
    expect(journal()).toEqual([["worklog", "submitted", "form"]]);
  });

  it("from the panel (manual entry) is sent and journaled with path panel_or_rpc", async () => {
    const { deps, task, posts, journal } = service();
    const entry = prepareWorklog({ taskId: task.id, durationSeconds: 900, comment: "Typed by me" }, deps.lifecycleDeps);
    await submitManualTimeEntry({ entryId: entry.id }, deps.worklogDeps);
    expect(posts()).toHaveLength(1);
    expect(journal()).toEqual([["worklog", "submitted", "panel_or_rpc"]]);
  });
});

describe("a status change", () => {
  it("from the approval form is sent and journaled once, with path form", async () => {
    const { deps, task, posts, journal } = service();
    const proposal = await proposeTransition({ taskId: task.id, transition: "Finish" }, deps.transitionDeps);
    await performApprovedTransition({ taskId: task.id, transitionId: "31", hash: proposal.hash }, deps.transitionDeps);
    expect(posts().map((request) => [request.url, request.body])).toEqual([["https://jira.example.com/rest/api/2/issue/B-1/transitions", '{"transition":{"id":"31"}}']]);
    expect(journal()).toEqual([["jira_transition", "submitted", "form"]]);
  });

  it("from the panel RPC is sent and journaled once, with path panel_or_rpc", async () => {
    const { deps, task, board, posts, journal } = service();
    await applyTransition(board.connectionId ?? deps.store.getBoard(task.boardId)!.connectionId!, "B-1", "31", deps.syncDeps);
    expect(posts()).toHaveLength(1);
    expect(journal()).toEqual([["jira_transition", "submitted", "panel_or_rpc"]]);
  });

  it("from a column move is sent and journaled with path panel_or_rpc", async () => {
    const { deps, task, posts, journal } = service();
    const done = deps.store.listColumns(task.boardId).find((column) => column.name === "Done")!;
    await moveTask(task.id, done.id, deps.syncDeps);
    expect(posts()).toHaveLength(1);
    expect(journal()).toEqual([["jira_transition", "submitted", "panel_or_rpc"]]);
  });

  it("a refusal by Jira on the form path is journaled as failed", async () => {
    const { deps, task, journal } = service();
    const proposal = await proposeTransition({ taskId: task.id, transition: "Finish" }, deps.transitionDeps);
    postStatus = 400;
    await expect(performApprovedTransition({ taskId: task.id, transitionId: "31", hash: proposal.hash }, deps.transitionDeps)).rejects.toMatchObject({ kind: "invalid" });
    expect(journal()).toEqual([["jira_transition", "failed", "form"]]);
  });
});

describe("a run's status changes", () => {
  it("take into work and complete are sent and journaled with path panel_or_rpc", async () => {
    const { deps, task, board, posts, journal } = service();
    const columns = deps.store.listColumns(board.id);
    // The host-facing parts (projects, spawner) are fakes; the rest, including the journal and fetch, is as composed.
    const lifecycleDeps = { ...deps.lifecycleDeps, projects: createFakeProjects(), runSpawner: createFakeRunSpawner() };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      sent.push({ method, url: String(input), body: String(init?.body ?? "") });
      if (method === "POST") return new Response(null, { status: 204 });
      return new Response(JSON.stringify({ transitions: [{ id: "11", name: "Start", to: { name: columns[1]!.name } }, { id: "31", name: "Finish", to: { name: columns[2]!.name } }] }));
    }) as typeof fetch;
    const run = await takeIntoWork({ taskId: task.id, projectId: "proj_1", startStatusId: columns[1]!.id, nextStatusId: columns[2]!.id }, lifecycleDeps);
    await completeRun({ runId: run.id }, lifecycleDeps);
    expect(posts().map((request) => request.body)).toEqual(['{"transition":{"id":"11"}}', '{"transition":{"id":"31"}}']);
    expect(journal()).toEqual([["jira_transition", "submitted", "panel_or_rpc"], ["jira_transition", "submitted", "panel_or_rpc"]]);
  });
});
