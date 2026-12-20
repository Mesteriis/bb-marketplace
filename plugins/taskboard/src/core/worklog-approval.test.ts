import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createBoard, createTask } from "./board.ts";
import { completeRun, takeIntoWork, updateTimeEntry, type LifecycleDeps } from "./lifecycle.ts";
import { prepareWorklog } from "./manual-worklogs.ts";
import { DomainError } from "./errors.ts";
import { markTimeEntryResolved, postApprovedWorklog, submitManualTimeEntry, worklogContentHash, type WorklogDeps } from "./worklog-approval.ts";
import { createFakeClock, createFakeCredentials, createFakeId, createFakeLifecycleStore, createFakeProjects, createFakeRunSpawner, createFakeStore, createFakeWorklogSink, createFakeWriteLog } from "./testing/fakes.ts";

const sha = (entry: { id: string; taskId: string; durationSeconds: number; comment: string }) =>
  createHash("sha256").update(JSON.stringify({ entryId: entry.id, taskId: entry.taskId, durationSeconds: entry.durationSeconds, comment: entry.comment })).digest("hex");

function setup(failWith?: Error) {
  const worklogs = createFakeWorklogSink();
  if (failWith !== undefined) worklogs.submitRemoteWorklog = async () => { throw failWith; };
  const log = createFakeWriteLog();
  const deps: WorklogDeps = { store: createFakeStore(), lifecycle: createFakeLifecycleStore(), projects: createFakeProjects(), runSpawner: createFakeRunSpawner(), worklogs, credentials: createFakeCredentials(), clock: createFakeClock(), idgen: createFakeId(), log };
  const board = createBoard("Work", deps);
  deps.store.saveBoard({ id: board.id, name: "Work", connectionId: "conn" });
  const task = createTask({ boardId: board.id, title: "Fix login", status: board.columns[0]!.id }, deps);
  deps.store.saveTask({ ...task, origin: "jira", originKey: "B-1" });
  return { deps, board, task, worklogs, log };
}

describe("origin of a time entry", () => {
  it("binds a dated draft to its time, id and thread, including after reconciliation", async () => {
    const { deps, task, worklogs } = setup();
    const input = { taskId: task.id, entryId: "dated", durationSeconds: 300, comment: "Fix", startedAtIso: "2025-10-10T12:05:00-03:00" };
    const origin = { origin: "agent", threadId: "th1" } as const;
    const entry = prepareWorklog(input, deps, origin);
    expect(entry.createdAtIso).toBe("2026-01-01T00:00:00.000Z");
    expect(prepareWorklog(input, deps, origin)).toEqual(entry);
    const other = { ...input, startedAtIso: "2025-10-11T12:05:00-03:00" };
    expect(() => prepareWorklog(other, deps, origin)).toThrow(/another time submission/);
    expect(() => prepareWorklog(input, deps, { ...origin, threadId: "th2" })).toThrow(/another time submission/);
    const changed = { ...entry, startedAtIso: other.startedAtIso };
    await expect(postApprovedWorklog({ entryId: entry.id, hash: worklogContentHash(changed) }, deps)).rejects.toThrow(/approval/);
    expect(worklogs.calls).toEqual([]);
    deps.lifecycle.saveTimeEntry({ ...entry, state: "unknown" });
    expect(markTimeEntryResolved({ entryId: entry.id }, deps).startedAtIso).toBe("2025-10-10T15:05:00.000Z");
    expect(worklogs.calls).toEqual([]);
  });

  it.each(["2025-02-29T12:00:00Z", "2025-10-10T12:00:00", "2025-10-10T12:00:00+25:00", "2026-01-01T01:00:01+01:00"])("rejects an invalid, ambiguous or future work start %s", (startedAtIso) => {
    const { deps, task } = setup();
    const input = { taskId: task.id, entryId: "bad", durationSeconds: 300, comment: "Fix", startedAtIso };
    expect(() => prepareWorklog(input, deps)).toThrow();
    expect(deps.lifecycle.getTimeEntry("bad")).toBeNull();
  });

  it("manual by default, agent with its thread, and never changed afterwards", () => {
    const { deps, task } = setup();
    const manual = prepareWorklog({ taskId: task.id, entryId: "m1", durationSeconds: 600, comment: "by hand" }, deps);
    expect(manual).toMatchObject({ origin: "manual", threadId: null });
    const agent = prepareWorklog({ taskId: task.id, entryId: "a1", durationSeconds: 600, comment: "by agent" }, deps, { origin: "agent", threadId: "th1" });
    expect(agent).toMatchObject({ origin: "agent", threadId: "th1" });
    expect(() => prepareWorklog({ taskId: task.id, entryId: "a1", durationSeconds: 600, comment: "by agent" }, deps)).toThrowError(expect.objectContaining({ kind: "conflict" }));
    expect(() => prepareWorklog({ taskId: task.id, entryId: "m1", durationSeconds: 600, comment: "by hand" }, deps, { origin: "agent", threadId: "th1" })).toThrowError(expect.objectContaining({ kind: "conflict" }));
    updateTimeEntry({ entryId: "a1", durationSeconds: 900, comment: "edited" }, deps);
    expect(deps.lifecycle.getTimeEntry("a1")).toMatchObject({ origin: "agent", threadId: "th1", durationSeconds: 900 });
  });

  it("a run's entry is origin run and remembers the run's thread", async () => {
    const { deps } = setup();
    const board = createBoard("Own", deps);
    const task = createTask({ boardId: board.id, title: "Own task", status: board.columns[0]!.id }, deps);
    const run = await takeIntoWork({ taskId: task.id, projectId: "p", startStatusId: board.columns[1]!.id, nextStatusId: board.columns[2]!.id }, deps);
    const entry = await completeRun({ runId: run.id }, deps);
    expect(entry).toMatchObject({ origin: "run", threadId: "thread_1" });
    expect(run.threadId).toBe("thread_1");
  });
});

describe("worklogContentHash", () => {
  it("binds the entry id, task, duration and comment", () => {
    const entry = { id: "e1", taskId: "t1", durationSeconds: 600, comment: "hi" };
    expect(worklogContentHash(entry)).toBe(sha(entry));
    expect(worklogContentHash({ ...entry, durationSeconds: 601 })).not.toBe(worklogContentHash(entry));
    expect(worklogContentHash({ ...entry, comment: "hi!" })).not.toBe(worklogContentHash(entry));
  });
});

describe("postApprovedWorklog: only the form's approval sends", () => {
  it("an approval for other content sends nothing", async () => {
    const { deps, task, worklogs } = setup();
    const entry = prepareWorklog({ taskId: task.id, entryId: "a1", durationSeconds: 600, comment: "x" }, deps, { origin: "agent", threadId: "th1" });
    await expect(postApprovedWorklog({ entryId: "a1", hash: "0".repeat(64) }, deps)).rejects.toMatchObject({ kind: "invalid" });
    await expect(postApprovedWorklog({ entryId: "missing", hash: entry.id }, deps)).rejects.toMatchObject({ kind: "not_found" });
    expect(worklogs.calls).toEqual([]);
    expect(deps.lifecycle.getTimeEntry("a1")!.state).toBe("pending");
  });

  it("sends the stored content once with the matching hash; a repeat is refused", async () => {
    const { deps, task, worklogs, log } = setup();
    const entry = prepareWorklog({ taskId: task.id, entryId: "a1", durationSeconds: 600, comment: "Investigated" }, deps, { origin: "agent", threadId: "th1" });
    const worklog = await postApprovedWorklog({ entryId: "a1", hash: worklogContentHash(entry) }, deps);
    expect(worklog).toMatchObject({ durationSeconds: 600, comment: "Investigated", remote: true });
    expect(worklogs.calls).toEqual([expect.objectContaining({ issueKey: "B-1", durationSeconds: 600, comment: "Investigated" })]);
    await expect(postApprovedWorklog({ entryId: "a1", hash: worklogContentHash(entry) }, deps)).rejects.toMatchObject({ kind: "conflict" });
    expect(worklogs.calls).toHaveLength(1);
    expect(log.entries).toEqual([{ id: expect.any(String), atIso: "2026-01-01T00:00:00.000Z", taskId: task.id, kind: "worklog", draftId: "a1", contentHash: sha(entry), length: 12, outcome: "submitted", path: "form", remoteId: "wl_1" }]);
  });

  it("an edit after the form was shown invalidates that approval", async () => {
    const { deps, task, worklogs } = setup();
    const entry = prepareWorklog({ taskId: task.id, entryId: "a1", durationSeconds: 600, comment: "shown" }, deps, { origin: "agent", threadId: "th1" });
    const shown = worklogContentHash(entry);
    updateTimeEntry({ entryId: "a1", durationSeconds: 36000, comment: "changed after" }, deps);
    await expect(postApprovedWorklog({ entryId: "a1", hash: shown }, deps)).rejects.toMatchObject({ kind: "invalid" });
    expect(worklogs.calls).toEqual([]);
  });

  it("journals a rejected send as failed and a lost connection as unknown, without the text", async () => {
    const rejected = setup(new DomainError("invalid", "no"));
    const a = prepareWorklog({ taskId: rejected.task.id, entryId: "a1", durationSeconds: 60, comment: "Secret text 98765" }, rejected.deps, { origin: "agent", threadId: "th1" });
    await postApprovedWorklog({ entryId: "a1", hash: worklogContentHash(a) }, rejected.deps).catch(() => undefined);
    expect(rejected.log.entries.map((entry) => entry.outcome)).toEqual(["failed"]);
    expect(JSON.stringify(rejected.log.entries)).not.toContain("Secret text");
    const lost = setup(new DomainError("network", "down"));
    const b = prepareWorklog({ taskId: lost.task.id, entryId: "a1", durationSeconds: 60, comment: "x" }, lost.deps, { origin: "agent", threadId: "th1" });
    await postApprovedWorklog({ entryId: "a1", hash: worklogContentHash(b) }, lost.deps).catch(() => undefined);
    expect(lost.log.entries.map((entry) => entry.outcome)).toEqual(["unknown"]);
  });

  it("records nothing for a refused approval", async () => {
    const { deps, task, log } = setup();
    prepareWorklog({ taskId: task.id, entryId: "a1", durationSeconds: 60, comment: "x" }, deps, { origin: "agent", threadId: "th1" });
    await postApprovedWorklog({ entryId: "a1", hash: "0".repeat(64) }, deps).catch(() => undefined);
    expect(log.entries).toEqual([]);
  });
});

describe("submitManualTimeEntry: the panel's narrow path", () => {
  it("sends only the stored content of a manual entry, journaled as panel_or_rpc", async () => {
    const { deps, task, worklogs, log } = setup();
    prepareWorklog({ taskId: task.id, entryId: "m1", durationSeconds: 1800, comment: "by hand" }, deps);
    const worklog = await submitManualTimeEntry({ entryId: "m1" }, deps);
    expect(worklog).toMatchObject({ durationSeconds: 1800, comment: "by hand" });
    expect(worklogs.calls).toHaveLength(1);
    expect(log.entries.map((entry) => [entry.kind, entry.outcome, entry.path, entry.length])).toEqual([["worklog", "submitted", "panel_or_rpc", 7]]);
    await expect(submitManualTimeEntry({ entryId: "m1" }, deps)).rejects.toMatchObject({ kind: "conflict" });
  });

  it("refuses entries made by an agent or a run: they need the form", async () => {
    const { deps, task, worklogs } = setup();
    prepareWorklog({ taskId: task.id, entryId: "a1", durationSeconds: 60, comment: "x" }, deps, { origin: "agent", threadId: "th1" });
    await expect(submitManualTimeEntry({ entryId: "a1" }, deps)).rejects.toMatchObject({ kind: "conflict" });
    const board = createBoard("Own", deps);
    const own = createTask({ boardId: board.id, title: "Own task", status: board.columns[0]!.id }, deps);
    const run = await takeIntoWork({ taskId: own.id, projectId: "p", startStatusId: board.columns[1]!.id, nextStatusId: board.columns[2]!.id }, deps);
    const runEntry = await completeRun({ runId: run.id }, deps);
    await expect(submitManualTimeEntry({ entryId: runEntry.id }, deps)).rejects.toMatchObject({ kind: "conflict" });
    expect(worklogs.calls).toEqual([]);
  });

  it("refuses an unknown entry", async () => {
    const { deps } = setup();
    await expect(submitManualTimeEntry({ entryId: "nope" }, deps)).rejects.toMatchObject({ kind: "not_found" });
  });
});

describe("a LifecycleDeps without a journal still compiles for the lifecycle itself", () => {
  it("takes the lifecycle deps", () => {
    const lifecycleOnly: LifecycleDeps = setup().deps;
    expect(lifecycleOnly.clock).toBeDefined();
  });
});

describe("marking a doubtful entry as logged leaves a journal entry", () => {
  it("journals marked_posted with the hash and length, as panel_or_rpc, and sends nothing", async () => {
    const lost = setup(new DomainError("network", "down"));
    const entry = prepareWorklog({ taskId: lost.task.id, entryId: "a1", durationSeconds: 60, comment: "doubtful" }, lost.deps, { origin: "agent", threadId: "th1" });
    await postApprovedWorklog({ entryId: "a1", hash: worklogContentHash(entry) }, lost.deps).catch(() => undefined);
    const before = lost.worklogs.calls.length;
    markTimeEntryResolved({ entryId: "a1", remoteId: "77" }, lost.deps);
    expect(lost.deps.lifecycle.getTimeEntry("a1")!.state).toBe("submitted");
    expect(lost.worklogs.calls).toHaveLength(before);
    expect(lost.log.entries.map((row) => [row.outcome, row.path, row.contentHash, row.length, row.remoteId])).toEqual([["unknown", "form", sha(entry), 8, null], ["marked_posted", "panel_or_rpc", sha(entry), 8, "77"]]);
  });

  it("journals nothing when the entry does not need resolution", () => {
    const { deps, task, log } = setup();
    prepareWorklog({ taskId: task.id, entryId: "m1", durationSeconds: 60, comment: "x" }, deps);
    expect(() => markTimeEntryResolved({ entryId: "m1" }, deps)).toThrowError(expect.objectContaining({ kind: "conflict" }));
    expect(log.entries).toEqual([]);
  });
});

