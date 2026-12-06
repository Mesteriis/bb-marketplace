import { describe, expect, it } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createBoard, createTask, prepareWorklog, updateTimeEntry, worklogContentHash, type WorklogDeps } from "../../core/index.ts";
import { createFakeClock, createFakeCredentials, createFakeId, createFakeLifecycleStore, createFakeProjects, createFakeRunSpawner, createFakeStore, createFakeWorklogSink, createFakeWriteLog } from "../../core/testing/fakes.ts";
import { createThreadLease } from "./approval-form.ts";
import { registerWorklogApprovalTool, runWorklogApproval } from "./worklog-approval-flow.ts";

type Request = { threadId: string; rendererId: string; title: string; payload: Record<string, unknown> };
type Answer = { outcome: "submitted"; value: unknown } | { outcome: "cancelled" };
const approve = (request: Request): Answer => ({ outcome: "submitted", value: { draftId: request.payload.draftId, hash: request.payload.hash } });

function setup(answer: (request: Request) => Answer | Promise<Answer> = approve) {
  const worklogs = createFakeWorklogSink();
  const log = createFakeWriteLog();
  const deps: WorklogDeps = { store: createFakeStore(), lifecycle: createFakeLifecycleStore(), projects: createFakeProjects(), runSpawner: createFakeRunSpawner(), worklogs, credentials: createFakeCredentials(), clock: createFakeClock(), idgen: createFakeId(), log };
  const requests: Request[] = [];
  const tools = new Map<string, { execute: (input: unknown, ctx: { threadId: string; signal: AbortSignal }) => Promise<unknown>; instructions?: string }>();
  const bb = {
    agents: { registerTool: (tool: { name: string; execute: never; instructions?: string }) => tools.set(tool.name, tool as never) },
    ui: { requestInput: async (request: Request) => { requests.push(request); return answer(request); } },
  } as unknown as BbPluginApi;
  const lease = createThreadLease();
  const names = registerWorklogApprovalTool(bb, deps, lease);
  const board = createBoard("Work", deps);
  deps.store.saveBoard({ id: board.id, name: "Work", connectionId: "conn" });
  const task = createTask({ boardId: board.id, title: "Fix login" }, deps);
  deps.store.saveTask({ ...task, origin: "jira", originKey: "B-1" });
  const prepare = (entryId = "e1", comment = "Investigated", threadId = "th1") => prepareWorklog({ taskId: task.id, entryId, durationSeconds: 5400, comment }, deps, { origin: "agent", threadId });
  const request = (entryId: string, threadId = "th1") => tools.get("worklog_request_submit")!.execute({ entryId }, { threadId, signal: new AbortController().signal });
  return { deps, worklogs, log, requests, tools, names, lease, bb, task, prepare, request };
}

describe("worklog_request_submit", () => {
  it("is the agent's only way to log time and carries the prohibition", () => {
    const { names, tools } = setup();
    expect(names).toEqual(["worklog_request_submit"]);
    expect(tools.get("worklog_request_submit")!.instructions).toContain("Never submit or cancel the form on their behalf");
  });

  it("shows the exact entry in a form in its thread and sends only after approval", async () => {
    const { deps, worklogs, requests, log, prepare, request } = setup();
    const entry = prepare();
    expect(await request("e1")).toBe("The time was logged.");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ threadId: "th1", rendererId: "taskboard-approve-write", title: "Approve time log", payload: { kind: "worklog", draftId: "e1", hash: worklogContentHash(entry), target: "B-1", taskTitle: "Fix login", headline: "Log 1 h 30 min to Jira", body: "Investigated" } });
    expect(worklogs.calls).toEqual([expect.objectContaining({ issueKey: "B-1", durationSeconds: 5400, comment: "Investigated" })]);
    expect(log.entries.map((entry) => [entry.kind, entry.outcome, entry.path])).toEqual([["worklog", "submitted", "form"]]);
  });

  it("sends nothing when the owner cancels", async () => {
    const { deps, worklogs, log, prepare, request } = setup(() => ({ outcome: "cancelled" }));
    prepare();
    expect(await request("e1")).toBe("The time log request was cancelled. Nothing was sent.");
    expect(worklogs.calls).toEqual([]);
    expect(deps.lifecycle.getTimeEntry("e1")!.state).toBe("pending");
    expect(log.entries.map((entry) => entry.outcome)).toEqual(["declined"]);
  });

  it.each([
    ["another entry id", (request: Request) => ({ draftId: "other", hash: request.payload.hash })],
    ["another hash", (request: Request) => ({ draftId: request.payload.draftId, hash: "0".repeat(64) })],
    ["extra fields", (request: Request) => ({ draftId: request.payload.draftId, hash: request.payload.hash, durationSeconds: 99999 })],
  ])("sends nothing for an answer with %s", async (_name, value) => {
    const { worklogs, log, prepare, request } = setup((req) => ({ outcome: "submitted", value: value(req) }));
    prepare();
    expect(await request("e1")).toBe("The approval did not match this time entry. Nothing was sent.");
    expect(worklogs.calls).toEqual([]);
    expect(log.entries.map((entry) => entry.outcome)).toEqual(["mismatch"]);
  });

  it("an edit made while the form was open cancels that approval", async () => {
    let deps!: WorklogDeps;
    const { deps: made, worklogs, prepare, request } = setup((req) => {
      updateTimeEntry({ entryId: "e1", durationSeconds: 36000, comment: "changed while the form was open" }, deps);
      return approve(req);
    });
    deps = made;
    prepare();
    expect(await request("e1")).toBe("The approval did not match the current content. Nothing was sent.");
    expect(worklogs.calls).toEqual([]);
  });

  it("refuses a request from another thread, a threadless entry, a posted entry and an unknown entry", async () => {
    const { deps, worklogs, requests, prepare, request, task } = setup();
    prepare("e1");
    expect(await request("e1", "other-thread")).toBe("Only the thread that owns this time entry can request its approval. Nothing was sent.");
    prepareWorklog({ taskId: task.id, entryId: "manual1", durationSeconds: 60, comment: "x" }, deps);
    expect(await request("manual1")).toBe("This time entry has no thread to show the approval form in. Nothing was sent.");
    expect(await request("nope")).toBe("Time entry not found. Nothing was sent.");
    expect(requests).toEqual([]);
    expect(worklogs.calls).toEqual([]);
    await request("e1");
    expect(await request("e1")).toBe("This time entry was already logged.");
    expect(requests).toHaveLength(1);
  });

  it("a thread with a pending form refuses a second request", async () => {
    let release!: (answer: Answer) => void;
    const first = new Promise<Answer>((resolve) => { release = resolve; });
    const { worklogs, requests, prepare, request } = setup((req) => (req.payload.draftId === "e1" ? first : approve(req)));
    prepare("e1");
    prepare("e2", "second");
    const pending = request("e1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await request("e2")).toBe("This thread already has a Taskboard approval pending. Nothing was sent.");
    expect(requests).toHaveLength(1);
    release({ outcome: "cancelled" });
    await pending;
    expect(worklogs.calls).toEqual([]);
  });

  it("the panel's request (no calling thread) opens the form in the entry's thread", async () => {
    const { bb, deps, lease, requests, worklogs, prepare } = setup();
    prepare();
    expect(await runWorklogApproval(bb, deps, lease, "e1", new AbortController().signal, null)).toBe("The time was logged.");
    expect(requests[0]!.threadId).toBe("th1");
    expect(worklogs.calls).toHaveLength(1);
  });
});
