import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import type { TaskRun, TimeEntry, WorklogRecord } from "../../core/lifecycle.ts";
import { createLifecycleStore } from "./lifecycle-store.ts";
import { MIGRATIONS } from "./sqlite-store.ts";

function makeStore() {
  const db = new Database(":memory:");
  for (const migration of MIGRATIONS) db.exec(migration);
  return createLifecycleStore(db);
}

describe("sqlite LifecycleStore", () => {
  it("round-trips a run, a time entry and a worklog", () => {
    const store = makeStore();
    const run: TaskRun = { id: "r1", taskId: "t1", projectId: "p1", environmentId: "e1", threadId: "th1", branchName: "DEMO-1", startStatusId: "c1", nextStatusId: "c2", state: "active", startedAtIso: "2026-06-01T09:00:00.000Z", completedAtIso: null, durationSeconds: null, deliveredSummary: null };
    store.saveRun(run);
    expect(store.getRun("r1")?.threadId).toBe("th1");
    expect(store.getRunByThread("th1")?.id).toBe("r1");
    expect(store.listRunsForTask("t1")).toHaveLength(1);

    const entry: TimeEntry = { id: "e1", runId: "r1", taskId: "t1", state: "pending", durationSeconds: 3600, comment: "", createdAtIso: "x", submittedAtIso: null, origin: "manual", threadId: null };
    store.saveTimeEntry(entry);
    expect(store.getTimeEntryByRun("r1")?.id).toBe("e1");
    expect(store.listPendingTimeEntries()).toHaveLength(1);

    const worklog: WorklogRecord = { id: "w1", taskId: "t1", runId: "r1", remote: true, remoteId: "10001", durationSeconds: 3600, comment: "done", startedAtIso: "x", createdAtIso: "y" };
    store.saveWorklog(worklog);
    expect(store.listWorklogsForTask("t1")[0].remoteId).toBe("10001");

    store.deleteRun("r1");
    expect(store.getRun("r1")).toBeNull();
  });

  it("claimCompletion rolls back the run when the entry insert fails unexpectedly", () => {
    const store = makeStore();
    store.saveRun({ id: "r1", taskId: "t1", projectId: "p1", environmentId: null, threadId: "th1", branchName: "B", startStatusId: "c1", nextStatusId: "c2", state: "active", startedAtIso: "x", completedAtIso: null, durationSeconds: null, deliveredSummary: null });
    const completed: TaskRun = { id: "r1", taskId: "t1", projectId: "p1", environmentId: null, threadId: "th1", branchName: "B", startStatusId: "c1", nextStatusId: "c2", state: "completed", startedAtIso: "x", completedAtIso: "y", durationSeconds: 60, deliveredSummary: null };
    const badEntry = { id: "e1", runId: "r1", taskId: "t1", state: "pending", durationSeconds: Number.NaN, comment: "", createdAtIso: "x", submittedAtIso: null, origin: "manual", threadId: null } as TimeEntry;
    expect(() => store.claimCompletion("r1", completed, badEntry)).toThrow();
    expect(store.getRun("r1")?.state).toBe("active");
    expect(store.getTimeEntryByRun("r1")).toBeNull();
  });

  it("keeps one open activity interval per run and closes it once", () => {
    const store = makeStore();
    store.openActivity("r1", "2026-06-01T09:00:00.000Z");
    store.openActivity("r1", "2026-06-01T09:05:00.000Z");
    expect(store.listActivity("r1")).toEqual([{ startedAtIso: "2026-06-01T09:00:00.000Z", endedAtIso: null }]);
    store.closeActivity("r1", "2026-06-01T09:10:00.000Z");
    store.closeActivity("r1", "2026-06-01T09:20:00.000Z");
    store.openActivity("r1", "2026-06-01T09:30:00.000Z");
    expect(store.listActivity("r1")).toEqual([
      { startedAtIso: "2026-06-01T09:00:00.000Z", endedAtIso: "2026-06-01T09:10:00.000Z" },
      { startedAtIso: "2026-06-01T09:30:00.000Z", endedAtIso: null },
    ]);
    expect(store.listActivity("other")).toEqual([]);
  });
});

it("migrates old time entries: a run's entry becomes run with the run's thread, the rest manual; origin never changes on update", () => {
  const db = new Database(":memory:");
  const originStart = MIGRATIONS.findIndex((statement) => statement.includes("ALTER TABLE time_entries ADD COLUMN origin"));
  expect(originStart).toBeGreaterThan(0);
  for (const migration of MIGRATIONS.slice(0, originStart)) db.exec(migration);
  db.prepare("INSERT INTO runs (id, task_id, project_id, environment_id, thread_id, branch_name, start_status_id, next_status_id, state, started_at) VALUES ('run1', 't1', 'p', NULL, 'th-run', NULL, 'c1', 'c2', 'completed', 'x')").run();
  const insert = db.prepare("INSERT INTO time_entries (id, run_id, task_id, state, duration_seconds, comment, created_at) VALUES (?, ?, 't1', 'pending', 60, 'c', 'x')");
  insert.run("entry-of-run", "run1");
  insert.run("standalone", "standalone");
  for (const migration of MIGRATIONS.slice(originStart)) db.exec(migration);
  const store = createLifecycleStore(db);
  expect(store.getTimeEntry("entry-of-run")).toMatchObject({ origin: "run", threadId: "th-run" });
  expect(store.getTimeEntry("standalone")).toMatchObject({ origin: "manual", threadId: null });
  expect(store.getTimeEntry("standalone")).not.toHaveProperty("startedAtIso");
  db.prepare("UPDATE time_entries SET origin = 'surprise' WHERE id = 'standalone'").run();
  expect(store.getTimeEntry("standalone")!.origin).toBe("agent");
  db.prepare("UPDATE time_entries SET origin = 'agent' WHERE id = 'standalone'").run();
  store.saveTimeEntry({ ...store.getTimeEntry("standalone")!, origin: "manual", threadId: "forged", durationSeconds: 90 });
  expect(store.getTimeEntry("standalone")).toMatchObject({ origin: "agent", threadId: null, durationSeconds: 90 });
});

it("lists the worklogs of every task whose start lies in a half-open range, oldest first", () => {
  const store = makeStore();
  const worklog = (id: string, startedAtIso: string) => ({ id, taskId: "t-" + id, runId: id, remote: false, remoteId: null, durationSeconds: 60, comment: "", startedAtIso, createdAtIso: startedAtIso });
  store.saveWorklog(worklog("b", "2026-06-10T00:00:00.000Z"));
  store.saveWorklog(worklog("a", "2026-06-09T23:59:59.000Z"));
  store.saveWorklog(worklog("c", "2026-06-11T00:00:00.000Z"));
  expect(store.listWorklogsBetween("2026-06-09T23:59:59.000Z", "2026-06-11T00:00:00.000Z").map((entry) => entry.id)).toEqual(["a", "b"]);
});

