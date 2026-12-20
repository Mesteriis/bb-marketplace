import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createBoard, createTask } from "./board.ts";
import { createConnection } from "./connections.ts";
import type { FetchLike } from "./jira.ts";
import { performApprovedTransition, proposeTransition, transitionContentHash, type TransitionDeps } from "./jira-transition.ts";
import { createFakeClock, createFakeCredentials, createFakeId, createFakeStore, createFakeWriteLog } from "./testing/fakes.ts";

const BASE = "https://jira.example.com";
const sha = (taskId: string, issueKey: string, transitionId: string, toName: string) => createHash("sha256").update(JSON.stringify({ taskId, issueKey, transitionId, toName })).digest("hex");

function setup(options: { transitions?: unknown[]; postStatus?: number; postThrows?: boolean } = {}) {
  const calls: Array<{ method: string; url: string; body: string }> = [];
  let transitions = options.transitions ?? [{ id: "11", name: "Start progress", to: { name: "In progress", id: "3" } }, { id: "31", name: "Finish", to: { name: "Done", id: "5" } }];
  const fetchFn: FetchLike = async (url, init) => {
    const method = init.method ?? "GET";
    calls.push({ method, url, body: String(init.body ?? "") });
    if (url.includes("/transitions") && method === "GET") return new Response(JSON.stringify({ transitions }));
    if (url.includes("/transitions") && method === "POST") {
      if (options.postThrows) throw new Error("socket closed");
      return new Response(null, { status: options.postStatus ?? 204 });
    }
    throw new Error("unexpected " + url);
  };
  const log = createFakeWriteLog();
  const store = createFakeStore();
  const deps: TransitionDeps = { store, credentials: createFakeCredentials(), idgen: createFakeId(), clock: createFakeClock(), fetchFn, log };
  const connection = createConnection({ name: "J", edition: "server", baseUrl: BASE, projectKey: "B", jql: "", credential: "tok" }, deps);
  const board = createBoard("Work", deps);
  store.saveBoard({ id: board.id, name: "Work", connectionId: connection.id });
  const task = createTask({ boardId: board.id, title: "Fix login", status: board.columns[0]!.id }, deps);
  store.saveTask({ ...task, origin: "jira", originKey: "B-1" });
  const local = createTask({ boardId: createBoard("Home", deps).id, title: "L" }, deps);
  return { deps, calls, log, task, board, local, setTransitions: (next: unknown[]) => { transitions = next; } };
}

describe("proposeTransition: a read, never a write", () => {
  it("resolves a transition by id or by name without case, and sends no POST", async () => {
    const { deps, calls, task } = setup();
    const byId = await proposeTransition({ taskId: task.id, transition: "31" }, deps);
    expect(byId).toEqual({ taskId: task.id, issueKey: "B-1", title: "Fix login", fromStatus: "To do", transitionId: "31", transitionName: "Finish", toName: "Done", hash: sha(task.id, "B-1", "31", "Done") });
    const byName = await proposeTransition({ taskId: task.id, transition: "start PROGRESS" }, deps);
    expect(byName.transitionId).toBe("11");
    const byTarget = await proposeTransition({ taskId: task.id, transition: "in progress" }, deps);
    expect(byTarget.transitionId).toBe("11");
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("refuses an unknown or ambiguous transition, a local task and an unknown task", async () => {
    const dup = setup({ transitions: [{ id: "1", name: "Go", to: { name: "Done" } }, { id: "2", name: "go", to: { name: "Closed" } }] });
    await expect(proposeTransition({ taskId: dup.task.id, transition: "go" }, dup.deps)).rejects.toMatchObject({ kind: "invalid" });
    const { deps, task, local } = setup();
    await expect(proposeTransition({ taskId: task.id, transition: "Nowhere" }, deps)).rejects.toMatchObject({ kind: "not_found" });
    await expect(proposeTransition({ taskId: local.id, transition: "31" }, deps)).rejects.toMatchObject({ kind: "not_found" });
    await expect(proposeTransition({ taskId: "nope", transition: "31" }, deps)).rejects.toMatchObject({ kind: "not_found" });
  });
});

describe("performApprovedTransition: only the approved transition goes out", () => {
  it("binds the chosen resolution id to the approval even for identical display names", async () => {
    const fields = { resolution: { required: true, allowedValues: [{ id: "80", name: "Closed" }, { id: "81", name: "Closed" }] } };
    const { deps, task, calls } = setup({ transitions: [{ id: "31", name: "Finish", to: { name: "Done" }, fields }] });
    const input = { taskId: task.id, transition: "31", resolutionId: "80" };
    const proposal = await proposeTransition(input, deps);
    const simulatedChange = { taskId: task.id, transitionId: "31", hash: proposal.hash, resolutionId: "81" };
    await expect(performApprovedTransition(simulatedChange, deps)).rejects.toMatchObject({ kind: "invalid" });
    expect(calls.filter(call => call.method === "POST")).toEqual([]);
  });

  it("an approval for another transition or task sends nothing", async () => {
    const { deps, calls, task, log } = setup();
    const proposal = await proposeTransition({ taskId: task.id, transition: "31" }, deps);
    await expect(performApprovedTransition({ taskId: task.id, transitionId: "11", hash: proposal.hash }, deps)).rejects.toMatchObject({ kind: "invalid" });
    await expect(performApprovedTransition({ taskId: task.id, transitionId: "31", hash: "0".repeat(64) }, deps)).rejects.toMatchObject({ kind: "invalid" });
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);
    expect(log.entries.map((entry) => entry.outcome)).toEqual(["mismatch", "mismatch"]);
  });

  it("moves the issue once, updates the local card, and journals it (hash and length, no text)", async () => {
    const { deps, calls, task, log, board } = setup();
    const proposal = await proposeTransition({ taskId: task.id, transition: "31" }, deps);
    const moved = await performApprovedTransition({ taskId: task.id, transitionId: "31", hash: proposal.hash }, deps);
    expect(calls.filter((call) => call.method === "POST")).toEqual([{ method: "POST", url: BASE + "/rest/api/2/issue/B-1/transitions", body: '{"transition":{"id":"31"}}' }]);
    expect(deps.store.listColumns(board.id).find((column) => column.id === moved.status)!.name).toBe("Done");
    expect(log.entries).toEqual([{ id: expect.any(String), atIso: "2026-01-01T00:00:00.000Z", taskId: task.id, kind: "jira_transition", draftId: task.id, contentHash: proposal.hash, length: 4, outcome: "submitted", path: "form", remoteId: null }]);
  });

  it("refuses when the workflow changed what that transition leads to since the owner saw it", async () => {
    const { deps, calls, task, setTransitions, log } = setup();
    const proposal = await proposeTransition({ taskId: task.id, transition: "31" }, deps);
    setTransitions([{ id: "31", name: "Finish", to: { name: "Rejected", id: "9" } }]);
    await expect(performApprovedTransition({ taskId: task.id, transitionId: "31", hash: proposal.hash }, deps)).rejects.toMatchObject({ kind: "invalid" });
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);
    expect(log.entries.map((entry) => entry.outcome)).toEqual(["mismatch"]);
  });

  it("journals a rejected move as failed and a lost connection as unknown", async () => {
    const rejected = setup({ postStatus: 400 });
    const a = await proposeTransition({ taskId: rejected.task.id, transition: "31" }, rejected.deps);
    await expect(performApprovedTransition({ taskId: rejected.task.id, transitionId: "31", hash: a.hash }, rejected.deps)).rejects.toMatchObject({ kind: "invalid" });
    expect(rejected.log.entries.map((entry) => entry.outcome)).toEqual(["failed"]);
    const lost = setup({ postThrows: true });
    const b = await proposeTransition({ taskId: lost.task.id, transition: "31" }, lost.deps);
    await expect(performApprovedTransition({ taskId: lost.task.id, transitionId: "31", hash: b.hash }, lost.deps)).rejects.toMatchObject({ kind: "network" });
    expect(lost.log.entries.map((entry) => entry.outcome)).toEqual(["unknown"]);
  });

  it("a local failure after the request went out is unknown, not failed", async () => {
    const { deps, task, log } = setup();
    const proposal = await proposeTransition({ taskId: task.id, transition: "31" }, deps);
    const store = deps.store;
    const save = store.saveTask.bind(store);
    store.saveTask = () => { throw new Error("disk full"); };
    await expect(performApprovedTransition({ taskId: task.id, transitionId: "31", hash: proposal.hash }, deps)).rejects.toMatchObject({ kind: "network" });
    store.saveTask = save;
    expect(log.entries.map((entry) => entry.outcome)).toEqual(["unknown"]);
  });

  it("works with the global fetch when the deps carry none", async () => {
    const { deps, task } = setup();
    const inner = deps.fetchFn!;
    const sent: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit) => { sent.push(String(init.method ?? "GET")); return inner(url, init); }) as typeof fetch;
    try {
      const proposal = await proposeTransition({ taskId: task.id, transition: "31" }, deps);
      const bare: TransitionDeps = { ...deps, fetchFn: undefined };
      await performApprovedTransition({ taskId: task.id, transitionId: "31", hash: proposal.hash }, bare);
    } finally { globalThis.fetch = original; }
    expect(sent.filter((method) => method === "POST")).toEqual(["POST"]);
  });

  it("a local failure after the request went out tells the caller the move may have happened", async () => {
    const { deps, task } = setup();
    const proposal = await proposeTransition({ taskId: task.id, transition: "31" }, deps);
    deps.store.saveTask = () => { throw new Error("disk full"); };
    await expect(performApprovedTransition({ taskId: task.id, transitionId: "31", hash: proposal.hash }, deps)).rejects.toMatchObject({ kind: "network" });
  });

  it.each([[401, "auth"], [403, "auth"], [404, "not_found"]])("Jira answering %i to the move is a refusal: failed, with its own error kind", async (status, kind) => {
    const { deps, task, log } = setup({ postStatus: status });
    const proposal = await proposeTransition({ taskId: task.id, transition: "31" }, deps);
    await expect(performApprovedTransition({ taskId: task.id, transitionId: "31", hash: proposal.hash }, deps)).rejects.toMatchObject({ kind });
    expect(log.entries.map((entry) => entry.outcome)).toEqual(["failed"]);
  });

  it("a task removed after Jira accepted the move is unknown, never failed", async () => {
    const { deps, task, log } = setup();
    const proposal = await proposeTransition({ taskId: task.id, transition: "31" }, deps);
    const inner = deps.fetchFn!;
    deps.fetchFn = async (url, init) => {
      const response = await inner(url, init);
      if ((init.method ?? "GET") === "POST") deps.store.deleteTask(task.id);
      return response;
    };
    await expect(performApprovedTransition({ taskId: task.id, transitionId: "31", hash: proposal.hash }, deps)).rejects.toMatchObject({ kind: "network" });
    expect(log.entries.map((entry) => entry.outcome)).toEqual(["unknown"]);
  });

  it.each([500, 502, 429])("Jira answering %i to the move may still have applied it: unknown", async (status) => {
    const { deps, task, log } = setup({ postStatus: status });
    const proposal = await proposeTransition({ taskId: task.id, transition: "31" }, deps);
    await expect(performApprovedTransition({ taskId: task.id, transitionId: "31", hash: proposal.hash }, deps)).rejects.toMatchObject({ kind: "http" });
    expect(log.entries.map((entry) => entry.outcome)).toEqual(["unknown"]);
  });

  it("hashes the task, issue, transition and target", () => {
    expect(transitionContentHash("t1", "B-1", "31", "Done")).toBe(sha("t1", "B-1", "31", "Done"));
    expect(transitionContentHash("t1", "B-1", "31", "Done")).not.toBe(transitionContentHash("t1", "B-1", "31", "Closed"));
  });
});
