import { expect, it } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createBoard, createConnection, createTask, type CommentDeps } from "../../core/index.ts";
import { createFakeClock, createFakeCommentDrafts, createFakeCredentials, createFakeId, createFakeStore, createFakeWriteLog } from "../../core/testing/fakes.ts";
import { createThreadLease } from "./approval-form.ts";
import { registerJiraCommentTools } from "./jira-comment-tools.ts";

type Request = { threadId: string; rendererId: string; title: string; timeoutMs?: number; payload: Record<string, unknown> };
type Answer = { outcome: "submitted"; value: unknown } | { outcome: "cancelled" };

function setup(answer: (request: Request) => Answer | Promise<Answer>) {
  const posts: string[] = [];
  const fetchFn = async (_url: string, init: RequestInit) => { posts.push(String(init.body)); return new Response(JSON.stringify({ id: "900" })); };
  const deps: CommentDeps = { store: createFakeStore(), credentials: createFakeCredentials(), idgen: createFakeId(), clock: createFakeClock(), fetchFn, drafts: createFakeCommentDrafts(), log: createFakeWriteLog() };
  const requests: Request[] = [];
  const tools = new Map<string, { execute: (input: unknown, ctx: { threadId: string; signal: AbortSignal }) => Promise<unknown>; instructions?: string; description: string }>();
  const bb = {
    agents: { registerTool: (tool: { name: string; execute: never; instructions?: string; description: string }) => tools.set(tool.name, tool as never) },
    ui: { requestInput: async (request: Request) => { requests.push(request); return answer(request); } },
  } as unknown as BbPluginApi;
  const names = registerJiraCommentTools(bb, deps, createThreadLease());
  const connection = createConnection({ name: "J", edition: "server", baseUrl: "https://jira.example.com", projectKey: "B", jql: "", credential: "tok" }, deps);
  const board = createBoard("Work", deps);
  deps.store.saveBoard({ id: board.id, name: "Work", connectionId: connection.id });
  const task = createTask({ boardId: board.id, title: "Fix login" }, deps);
  deps.store.saveTask({ ...task, origin: "jira", originKey: "B-1" });
  const propose = (input: unknown, threadId = "th1") => tools.get("jira_comment_propose")!.execute(input, { threadId, signal: new AbortController().signal });
  return { deps, posts, requests, names, tools, task, propose };
}

const approve = (request: Request): Answer => ({ outcome: "submitted", value: { draftId: request.payload.draftId, hash: request.payload.hash } });

it("registers only the propose tool, with the prohibition in its instructions", () => {
  const { names, tools } = setup(approve);
  expect(names).toEqual(["jira_comment_propose"]);
  expect([...tools.keys()]).toEqual(["jira_comment_propose"]);
  expect(tools.get("jira_comment_propose")!.instructions).toContain("Never submit or cancel the form on their behalf");
});

it("opens the approval form with the exact text and sends it only after the owner approves", async () => {
  const { deps, posts, requests, task, propose } = setup(approve);
  const result = await propose({ taskId: task.id, draftId: "d1", body: "Retest on staging" });
  expect(result).toBe("Jira confirmed the comment was posted.");
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ threadId: "th1", rendererId: "taskboard-approve-write", title: "Approve Jira comment", payload: { kind: "jira_comment", draftId: "d1", target: "B-1", taskTitle: "Fix login", headline: "Post this comment to Jira", body: "Retest on staging" } });
  expect(posts).toEqual(['{"body":"Retest on staging"}']);
  expect(deps.drafts.getDraft("d1")!.state).toBe("submitted");
  expect((deps.log as ReturnType<typeof createFakeWriteLog>).entries.map((entry) => [entry.outcome, entry.path])).toEqual([["submitted", "form"]]);
});

it("sends nothing when the owner cancels, and the draft stays pending", async () => {
  const { deps, posts, task, propose } = setup(() => ({ outcome: "cancelled" }));
  expect(await propose({ taskId: task.id, draftId: "d1", body: "x" })).toBe("The Jira comment request was cancelled. Nothing was sent.");
  expect(posts).toEqual([]);
  expect(deps.drafts.getDraft("d1")!.state).toBe("pending");
  expect((deps.log as ReturnType<typeof createFakeWriteLog>).entries.map((entry) => [entry.outcome, entry.path, entry.draftId])).toEqual([["declined", "form", "d1"]]);
});

it.each([
  ["another draft id", (request: Request) => ({ draftId: "other", hash: request.payload.hash })],
  ["another hash", (request: Request) => ({ draftId: request.payload.draftId, hash: "0".repeat(64) })],
  ["extra fields", (request: Request) => ({ draftId: request.payload.draftId, hash: request.payload.hash, body: "changed" })],
  ["not an object", () => "approve"],
])("sends nothing for an answer with %s", async (_name, value) => {
  const { deps, posts, task, propose } = setup((request) => ({ outcome: "submitted", value: value(request) as never }));
  expect(await propose({ taskId: task.id, draftId: "d1", body: "x" })).toBe("The approval did not match this comment. Nothing was sent.");
  expect(posts).toEqual([]);
  expect((deps.log as ReturnType<typeof createFakeWriteLog>).entries.map((entry) => entry.outcome)).toEqual(["mismatch"]);
});

it("a new text needs a new draft id and a new approval", async () => {
  const { posts, requests, task, propose } = setup(approve);
  await propose({ taskId: task.id, draftId: "d1", body: "first" });
  expect(await propose({ taskId: task.id, draftId: "d1", body: "changed text" })).toMatchObject({ isError: true });
  expect(posts).toHaveLength(1);
  await propose({ taskId: task.id, draftId: "d2", body: "changed text" });
  expect(requests).toHaveLength(2);
  expect(posts).toEqual(['{"body":"first"}', '{"body":"changed text"}']);
});

it("proposing an already posted draft again opens no form and sends nothing", async () => {
  const { posts, requests, task, propose } = setup(approve);
  await propose({ taskId: task.id, draftId: "d1", body: "x" });
  expect(await propose({ taskId: task.id, draftId: "d1", body: "x" })).toBe("This comment was already posted to Jira.");
  expect(requests).toHaveLength(1);
  expect(posts).toHaveLength(1);
});

it("a second proposal in a thread that already waits for the owner is refused", async () => {
  let release!: (answer: Answer) => void;
  const first = new Promise<Answer>((resolve) => { release = resolve; });
  const { posts, requests, task, propose } = setup((request) => (request.payload.draftId === "d1" ? first : approve(request)));
  const pending = propose({ taskId: task.id, draftId: "d1", body: "first" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(await propose({ taskId: task.id, draftId: "d2", body: "second" })).toBe("This thread already has a Taskboard approval pending. Nothing was sent.");
  expect(requests).toHaveLength(1);
  release({ outcome: "cancelled" });
  await pending;
  expect(posts).toEqual([]);
  expect(await propose({ taskId: task.id, draftId: "d2", body: "second" })).toBe("Jira confirmed the comment was posted.");
});

it("refuses a local task and sends nothing", async () => {
  const { deps, posts, requests, propose } = setup(approve);
  const local = createTask({ boardId: createBoard("Home", deps).id, title: "L" }, deps);
  expect(await propose({ taskId: local.id, body: "x" })).toMatchObject({ isError: true });
  expect(requests).toEqual([]);
  expect(posts).toEqual([]);
});

it("tells the agent when Jira may have received the comment", async () => {
  const { deps, task, propose } = setup(approve);
  deps.fetchFn = async () => { throw new Error("socket closed"); };
  expect(await propose({ taskId: task.id, draftId: "d1", body: "x" })).toBe("Jira did not confirm the comment. It may already be posted: the owner must check Jira before any retry.");
  expect(deps.drafts.getDraft("d1")!.state).toBe("unknown");
  expect(await propose({ taskId: task.id, draftId: "d1", body: "x" })).toBe("This comment may already be in Jira. The owner must check Jira in Taskboard. Nothing was sent.");
});
