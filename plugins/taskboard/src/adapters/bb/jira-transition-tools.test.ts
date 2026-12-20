import { expect, it } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createBoard, createConnection, createTask, type TransitionDeps } from "../../core/index.ts";
import { createFakeClock, createFakeCredentials, createFakeId, createFakeStore, createFakeWriteLog } from "../../core/testing/fakes.ts";
import { createThreadLease } from "./approval-form.ts";
import { registerJiraTransitionTools } from "./jira-transition-tools.ts";

type Request = { threadId: string; rendererId: string; title: string; payload: Record<string, unknown> };
type Answer = { outcome: "submitted"; value: unknown } | { outcome: "cancelled" };

function setup(answer: (request: Request) => Answer | Promise<Answer>, fields?: unknown) {
  const posts: string[] = [];
  const fetchFn = async (_url: string, init: RequestInit) => {
    if ((init.method ?? "GET") === "POST") { posts.push(String(init.body)); return new Response(null, { status: 204 }); }
    return new Response(JSON.stringify({ transitions: [{ id: "31", name: "Finish", to: { name: "Done", id: "5" }, ...(_url.includes("expand=transitions.fields") ? { fields } : {}) }] }));
  };
  const log = createFakeWriteLog();
  const deps: TransitionDeps = { store: createFakeStore(), credentials: createFakeCredentials(), idgen: createFakeId(), clock: createFakeClock(), fetchFn, log };
  const requests: Request[] = [];
  const tools = new Map<string, { execute: (input: unknown, ctx: { threadId: string; signal: AbortSignal }) => Promise<unknown>; instructions?: string }>();
  const bb = {
    agents: { registerTool: (tool: { name: string; execute: never; instructions?: string }) => tools.set(tool.name, tool as never) },
    ui: { requestInput: async (request: Request) => { requests.push(request); return answer(request); } },
  } as unknown as BbPluginApi;
  const names = registerJiraTransitionTools(bb, deps, createThreadLease());
  const connection = createConnection({ name: "J", edition: "server", baseUrl: "https://jira.example.com", projectKey: "B", jql: "", credential: "tok" }, deps);
  const board = createBoard("Work", deps);
  deps.store.saveBoard({ id: board.id, name: "Work", connectionId: connection.id });
  const task = createTask({ boardId: board.id, title: "Fix login" }, deps);
  deps.store.saveTask({ ...task, origin: "jira", originKey: "B-1" });
  const propose = (input: unknown) => tools.get("jira_transition_propose")!.execute(input, { threadId: "th1", signal: new AbortController().signal });
  return { deps, posts, requests, names, tools, task, propose, log };
}

const approve = (request: Request): Answer => ({ outcome: "submitted", value: { draftId: request.payload.draftId, hash: request.payload.hash } });

it("shows a Jira resolution and sends only the selected ID after approval", async () => {
  const fields = { resolution: { required: true, allowedValues: [{ id: "80", name: "Fixed" }, { id: "81", name: "Duplicate" }] } };
  const { posts, requests, propose, task } = setup((req) => {
    expect(posts).toEqual([]);
    return approve(req);
  }, fields);
  expect(await propose({ taskId: task.id, transition: "31" })).toMatchObject({ isError: true });
  expect(await propose({ taskId: task.id, transition: "31", resolutionId: "999" })).toMatchObject({ isError: true });
  expect(requests).toEqual([]);
  expect(await propose({ taskId: task.id, transition: "31", resolutionId: "80" })).toContain("Jira confirmed");
  expect(requests[0]!.payload.body).toBe("To do -> Done (Finish)\nResolution: Fixed (80)");
  expect(posts.map(body => JSON.parse(body))).toEqual([{ transition: { id: "31" }, fields: { resolution: { id: "80" } } }]);
});

it.each(["removed", "renamed", "cancelled"])("sends no move if the resolution was %s during approval", async (scenario) => {
  const fields = { resolution: { required: true, allowedValues: [{ id: "80", name: "Fixed" }] } };
  const { posts, requests, propose, task, log } = setup((req) => {
    if (scenario === "cancelled") return { outcome: "cancelled" };
    if (scenario === "removed") fields.resolution.allowedValues = [];
    if (scenario === "renamed") fields.resolution.allowedValues[0]!.name = "Rejected";
    return approve(req);
  }, fields);
  await propose({ taskId: task.id, transition: "31", resolutionId: "80" });
  expect(requests).toHaveLength(1);
  expect(posts).toEqual([]);
  expect(log.entries.map(e => e.outcome)).toEqual([scenario === "cancelled" ? "declined" : "mismatch"]);
});

it("registers one tool carrying the prohibition", () => {
  const { names, tools } = setup(approve);
  expect(names).toEqual(["jira_transition_propose"]);
  expect(tools.get("jira_transition_propose")!.instructions).toContain("Never submit or cancel the form on their behalf");
});

it("shows the exact move in the form and moves the issue only after approval", async () => {
  const { posts, requests, task, propose, log } = setup(approve);
  const result = await propose({ taskId: task.id, transition: "Finish" });
  expect(result).toContain("Jira confirmed the move to Done");
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ threadId: "th1", rendererId: "taskboard-approve-write", title: "Approve Jira status change", payload: { kind: "jira_transition", draftId: task.id, target: "B-1", taskTitle: "Fix login", headline: "Move this Jira task to Done", body: "To do -> Done (Finish)" } });
  expect(posts).toEqual(['{"transition":{"id":"31"}}']);
  expect(log.entries.map((entry) => [entry.kind, entry.outcome, entry.path])).toEqual([["jira_transition", "submitted", "form"]]);
});

it("moves nothing when the owner cancels", async () => {
  const { posts, task, propose, log } = setup(() => ({ outcome: "cancelled" }));
  expect(await propose({ taskId: task.id, transition: "31" })).toBe("The status change request was cancelled. Nothing was changed.");
  expect(posts).toEqual([]);
  expect(log.entries.map((entry) => entry.outcome)).toEqual(["declined"]);
});

it.each([
  ["another task id", (request: Request) => ({ draftId: "other", hash: request.payload.hash })],
  ["another hash", (request: Request) => ({ draftId: request.payload.draftId, hash: "0".repeat(64) })],
  ["extra fields", (request: Request) => ({ draftId: request.payload.draftId, hash: request.payload.hash, transition: "11" })],
  ["not an object", () => "approve"],
])("moves nothing for an answer with %s", async (_name, value) => {
  const { posts, task, propose, log } = setup((request) => ({ outcome: "submitted", value: value(request) as never }));
  expect(await propose({ taskId: task.id, transition: "31" })).toBe("The approval did not match this status change. Nothing was changed.");
  expect(posts).toEqual([]);
  expect(log.entries.map((entry) => entry.outcome)).toEqual(["mismatch"]);
});

it("opens no form for a local task or an unknown transition", async () => {
  const { deps, requests, posts, task, propose } = setup(approve);
  const local = createTask({ boardId: createBoard("Home", deps).id, title: "L" }, deps);
  expect(await propose({ taskId: local.id, transition: "31" })).toMatchObject({ isError: true });
  expect(await propose({ taskId: task.id, transition: "Nowhere" })).toMatchObject({ isError: true });
  expect(await propose({ taskId: task.id, transition: "31", extra: 1 })).toMatchObject({ isError: true });
  expect(requests).toEqual([]);
  expect(posts).toEqual([]);
});

it("tells the agent when Jira may have received the move", async () => {
  const { deps, task, propose, log } = setup(approve);
  const read = deps.fetchFn;
  deps.fetchFn = async (url, init) => { if ((init.method ?? "GET") === "POST") throw new Error("socket closed"); return read!(url, init); };
  expect(await propose({ taskId: task.id, transition: "31" })).toBe("Jira did not confirm the status change. It may have happened: the owner must check Jira before any retry.");
  expect(log.entries.map((entry) => entry.outcome)).toEqual(["unknown"]);
});

it("a second proposal while the owner has not answered is refused", async () => {
  let release!: (answer: Answer) => void;
  const first = new Promise<Answer>((resolve) => { release = resolve; });
  const { posts, requests, task, propose } = setup(() => first);
  const pending = propose({ taskId: task.id, transition: "31" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(await propose({ taskId: task.id, transition: "31" })).toBe("This thread already has a Taskboard approval pending. Nothing was changed.");
  expect(requests).toHaveLength(1);
  release({ outcome: "cancelled" });
  await pending;
  expect(posts).toEqual([]);
});
