import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { createHumanStepStore } from "./human-step-store.ts";
import { MIGRATIONS } from "./sqlite-store.ts";

function makeStore() {
  const db = new Database(":memory:");
  for (const migration of MIGRATIONS) db.exec(migration);
  // A step counts only while its task exists.
  const addTask = db.prepare("INSERT INTO tasks (id, board_id, title, status, created_at, updated_at) VALUES (?, 'b', 't', 'c', 'x', 'x')");
  for (const id of ["t1", "t2", "t3"]) addTask.run(id);
  return createHumanStepStore(db);
}

const step = { taskId: "t1", threadId: "th1", instruction: "confirm", state: "waiting" as const, note: null, requestedAtIso: "2026-12-01T09:00:00.000Z", doneAtIso: null, notified: false };

it("round-trips a step and counts waiting ones per thread", () => {
  const store = makeStore();
  store.save(step);
  store.save({ ...step, taskId: "t2" });
  store.save({ ...step, taskId: "t3", threadId: "th2" });
  expect(store.get("t1")).toEqual(step);
  expect(store.get("none")).toBeNull();
  expect(store.countWaitingByThread("th1")).toBe(2);
  expect(store.countWaitingByThread("th2")).toBe(1);
});

it("claims done once with the note, and a second claim fails", () => {
  const store = makeStore();
  store.save(step);
  expect(store.claimDone("t1", "2026-12-01T10:00:00.000Z", "ok")).toBe(true);
  expect(store.claimDone("t1", "2026-12-01T11:00:00.000Z", "again")).toBe(false);
  expect(store.get("t1")).toMatchObject({ state: "done", note: "ok", doneAtIso: "2026-12-01T10:00:00.000Z", notified: false });
  expect(store.countWaitingByThread("th1")).toBe(0);
  store.setNotified("t1");
  expect(store.get("t1")!.notified).toBe(true);
});

it("saving again never reopens or rewrites a step", () => {
  const store = makeStore();
  store.save(step);
  store.claimDone("t1", "x", null);
  store.save({ ...step, instruction: "changed" });
  expect(store.get("t1")).toMatchObject({ state: "done", instruction: "confirm" });
});

it("a step whose task was deleted no longer counts against its thread", () => {
  const db = new Database(":memory:");
  for (const migration of MIGRATIONS) db.exec(migration);
  const store = createHumanStepStore(db);
  const addTask = db.prepare("INSERT INTO tasks (id, board_id, title, status, created_at, updated_at) VALUES (?, 'b', 't', 'c', 'x', 'x')");
  addTask.run("t1");
  addTask.run("t2");
  store.save(step);
  store.save({ ...step, taskId: "t2" });
  expect(store.countWaitingByThread("th1")).toBe(2);
  db.prepare("DELETE FROM tasks WHERE id = 't1'").run();
  expect(store.countWaitingByThread("th1")).toBe(1);
});

