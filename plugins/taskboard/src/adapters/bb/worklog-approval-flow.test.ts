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
  const dated = (entryId: string, startedAtIso = "2025-11-03T12:05:00+01:00", threadId = "th1", taskId = task.id) => {
    const input = { taskId, entryId, durationSeconds: 1800, comment: "Retest " + entryId, startedAtIso };
    return prepareWorklog(input, deps, { origin: "agent", threadId });
  };
  const batch = (additionalEntryIds: string[] = ["e2"], signal = new AbortController().signal) =>
    tools.get("worklog_request_submit")!.execute({ entryId: "e1", additionalEntryIds }, { threadId: "th1", signal });
  return { deps, worklogs, log, requests, tools, names, lease, bb, task, prepare, request, dated, batch };
}

describe("one owner review for dated Jira worklogs", () => {
  it("shows all entries in order and submits each approved row once", async () => {
    const { deps, worklogs, task, requests, dated, batch, log } = setup((req) => {
      expect(worklogs.calls).toEqual([]);
      return approve(req);
    });
    const other = { ...task, id: "another", title: "Test", origin: "jira" as const, originKey: "B-2" };
    deps.store.saveTask(other);
    dated("e1");
    dated("e2", "2025-11-05T07:18:00Z", "th1", other.id);
    expect(await batch()).toBe("Logged all 2 approved time entries.");
    expect(requests).toMatchObject([{ threadId: "th1", rendererId: "taskboard-approve-write", payload: {
      kind: "worklog_batch", draftId: "e1", hash: expect.stringMatching(/^[0-9a-f]{64}$/), rows: [
        { target: "B-1", taskTitle: "Fix login", startedAtIso: "2025-11-03T12:05:00+01:00", durationSeconds: 1800, body: "Retest e1" },
        { target: "B-2", taskTitle: "Test", startedAtIso: "2025-11-05T07:18:00Z", durationSeconds: 1800, body: "Retest e2" },
      ],
    } }]);
    expect(worklogs.calls).toMatchObject([{ issueKey: "B-1", startedAtIso: "2025-11-03T11:05:00.000Z" }, { issueKey: "B-2", startedAtIso: "2025-11-05T07:18:00.000Z" }]);
    expect(log.entries.map(e => [e.draftId, e.outcome, e.path])).toEqual([["e1", "submitted", "form"], ["e2", "submitted", "form"]]);
    await batch();
    expect(requests).toHaveLength(1);
    expect(worklogs.calls).toHaveLength(2);
  });

  it("refuses a duplicate, a missing, undated or cross-thread draft, and a pending form", async () => {
    const { dated, prepare, batch, requests, lease, worklogs } = setup();
    dated("e1");
    dated("foreign", undefined, "th2");
    prepare("undated");
    for (const id of ["e1", "missing", "foreign", "undated"]) await batch([id]);
    dated("e2");
    const release = lease("th1")!;
    await batch();
    release();
    expect(requests).toEqual([]);
    expect(worklogs.calls).toEqual([]);
  });

  it.each(["cancel", "wrong hash", "wrong id", "edited date", "edited comment", "retargeted", "aborted"])("sends no rows on %s and frees the form", async (scenario) => {
    const controller = new AbortController();
    const { deps, task, dated, batch, worklogs, lease, requests, log } = setup((req) => {
      if (scenario === "cancel") return { outcome: "cancelled" };
      if (scenario === "aborted") controller.abort();
      if (scenario === "wrong hash") return { outcome: "submitted", value: { draftId: "e1", hash: worklogContentHash(deps.lifecycle.getTimeEntry("e1")!) } };
      if (scenario === "wrong id") return { outcome: "submitted", value: { draftId: "e2", hash: req.payload.hash } };
      if (scenario === "edited comment") updateTimeEntry({ entryId: "e2", durationSeconds: 1800, comment: "modified" }, deps);
      if (scenario === "edited date") {
        const changed = { ...deps.lifecycle.getTimeEntry("e2")!, startedAtIso: "2025-11-03T13:05:00+01:00" };
        deps.lifecycle.saveTimeEntry(changed);
      }
      if (scenario === "retargeted") deps.store.saveTask({ ...task, origin: "jira", originKey: "B-3" });
      return approve(req);
    });
    dated("e1");
    dated("e2");
    expect(await batch(["e2"], controller.signal)).toContain("Nothing was sent");
    expect(requests).toHaveLength(1);
    expect(worklogs.calls).toEqual([]);
    expect(lease.isBusy("th1")).toBe(false);
    const outcome = ["cancel", "aborted"].includes(scenario) ? "declined" : "mismatch";
    expect(log.entries.map(e => e.outcome)).toEqual([outcome, outcome]);
  });

  it.each(["lost reply", "edit", "abort"])("stops a partial send on %s without repeating rows", async (scenario) => {
    const { deps, dated, batch, worklogs, lease } = setup();
    const controller = new AbortController();
    const send = worklogs.submitRemoteWorklog;
    worklogs.submitRemoteWorklog = async (input) => {
      const result = await send(input);
      if (scenario === "lost reply" && input.comment === "Retest e2") throw new Error("offline");
      if (scenario === "edit") updateTimeEntry({ entryId: "e2", durationSeconds: 1800, comment: "after first" }, deps);
      if (scenario === "abort") controller.abort();
      return result;
    };
    dated("e1");
    dated("e2");
    dated("e3");
    expect(await batch(["e2", "e3"], controller.signal)).toContain("Logged 1 of 3");
    expect(worklogs.calls.map(e => e.comment)).toEqual(scenario === "lost reply" ? ["Retest e1", "Retest e2"] : ["Retest e1"]);
    expect(deps.lifecycle.getTimeEntry("e1")!.state).toBe("submitted");
    expect(deps.lifecycle.getTimeEntry("e2")!.state).toBe(scenario === "lost reply" ? "unknown" : "pending");
    expect(deps.lifecycle.getTimeEntry("e3")!.state).toBe("pending");
    expect(lease.isBusy("th1")).toBe(false);
  });
});

describe("worklog_request_submit", () => {
  it("shows the calendar date, clock time, UTC offset and exact duration the owner approves", async () => {
    const { deps, task, requests, request, worklogs } = setup();
    const input = { taskId: task.id, entryId: "dated", durationSeconds: 1810, comment: "Retest", startedAtIso: "2025-10-10T12:05:00+01:00" };
    prepareWorklog(input, deps, { origin: "agent", threadId: "th1" });
    expect(await request("dated")).toBe("The time was logged.");
    expect(requests[0]!.payload).toMatchObject({ headline: "Log 30 min 10 s to Jira · 2025-10-10 12:05:00+01:00", body: "Retest", target: "B-1" });
    expect(worklogs.calls).toMatchObject([{ startedAtIso: "2025-10-10T11:05:00.000Z" }]);
  });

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
