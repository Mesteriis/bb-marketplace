import { describe, expect, it } from "vitest";
import { unionSeconds, markThreadActive, markThreadIdle } from "./activity.ts";
import { createBoard, createTask } from "./board.ts";
import { completeRun, takeIntoWork, type LifecycleDeps } from "./lifecycle.ts";
import { createFakeClock, createFakeCredentials, createFakeId, createFakeLifecycleStore, createFakeProjects, createFakeRunSpawner, createFakeStore, createFakeWorklogSink } from "./testing/fakes.ts";

const T0 = Date.parse("2026-06-01T09:00:00.000Z");
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();

describe("unionSeconds", () => {
  it("merges overlapping intervals without double counting", () => {
    expect(unionSeconds([{ startedAtIso: at(0), endedAtIso: at(60) }, { startedAtIso: at(30), endedAtIso: at(120) }])).toBe(120);
  });
  it("adds disjoint intervals and ignores the gap", () => {
    expect(unionSeconds([{ startedAtIso: at(20), endedAtIso: at(30) }, { startedAtIso: at(0), endedAtIso: at(10) }])).toBe(20);
  });
  it("counts nested intervals once", () => {
    expect(unionSeconds([{ startedAtIso: at(0), endedAtIso: at(100) }, { startedAtIso: at(10), endedAtIso: at(20) }])).toBe(100);
  });
  it("is zero for no intervals, empty and reversed intervals", () => {
    expect(unionSeconds([])).toBe(0);
    expect(unionSeconds([{ startedAtIso: at(5), endedAtIso: at(5) }, { startedAtIso: at(9), endedAtIso: at(3) }])).toBe(0);
  });
  it("skips unreadable timestamps", () => {
    expect(unionSeconds([{ startedAtIso: "nope", endedAtIso: at(10) }, { startedAtIso: at(0), endedAtIso: at(7) }])).toBe(7);
  });
});

function setup() {
  const clock = createFakeClock(new Date(at(0)));
  const lifecycle = createFakeLifecycleStore();
  const deps: LifecycleDeps = { store: createFakeStore(), lifecycle, projects: createFakeProjects(), runSpawner: createFakeRunSpawner(), worklogs: createFakeWorklogSink(), credentials: createFakeCredentials(), clock, idgen: createFakeId() };
  const board = createBoard("B", deps);
  const task = createTask({ boardId: board.id, title: "T", status: board.columns[0].id }, deps);
  return { deps, clock, lifecycle, board, task };
}

describe("run activity", () => {
  it("records the time the thread really worked, not the wall-clock span", async () => {
    const { deps, clock, board, task } = setup();
    const run = await takeIntoWork({ taskId: task.id, projectId: "p", startStatusId: board.columns[1].id, nextStatusId: board.columns[2].id }, deps);
    // spawned and working from t=0; idle at 10 min
    clock.advance(600_000);
    markThreadIdle(run.threadId!, deps);
    clock.advance(2_400_000); // waits 40 min for the owner
    markThreadActive(run.threadId!, deps); // t = 50 min
    clock.advance(600_000);
    markThreadIdle(run.threadId!, deps); // t = 60 min
    clock.advance(1_800_000); // t = 90 min, owner asks to finish
    const entry = await completeRun({ runId: run.id }, deps);
    expect(entry.durationSeconds).toBe(1200);
    expect(deps.lifecycle.getRun(run.id)!.durationSeconds).toBe(1200);
  });

  it("closes a still-working interval at completion", async () => {
    const { deps, clock, board, task } = setup();
    const run = await takeIntoWork({ taskId: task.id, projectId: "p", startStatusId: board.columns[1].id, nextStatusId: board.columns[2].id }, deps);
    clock.advance(300_000);
    const entry = await completeRun({ runId: run.id }, deps);
    expect(entry.durationSeconds).toBe(300);
  });

  it("ignores repeated active and idle events and unknown threads", async () => {
    const { deps, clock, board, task } = setup();
    const run = await takeIntoWork({ taskId: task.id, projectId: "p", startStatusId: board.columns[1].id, nextStatusId: board.columns[2].id }, deps);
    clock.advance(60_000);
    markThreadActive(run.threadId!, deps);
    clock.advance(60_000);
    markThreadIdle(run.threadId!, deps);
    markThreadIdle(run.threadId!, deps);
    markThreadIdle("thread_unknown", deps);
    markThreadActive("thread_unknown", deps);
    clock.advance(600_000);
    expect((await completeRun({ runId: run.id }, deps)).durationSeconds).toBe(120);
  });

  it("does not reopen activity on a completed run", async () => {
    const { deps, clock, board, task } = setup();
    const run = await takeIntoWork({ taskId: task.id, projectId: "p", startStatusId: board.columns[1].id, nextStatusId: board.columns[2].id }, deps);
    clock.advance(60_000);
    await completeRun({ runId: run.id }, deps);
    markThreadActive(run.threadId!, deps);
    expect(deps.lifecycle.listActivity(run.id)).toHaveLength(1);
    expect(deps.lifecycle.listActivity(run.id)[0]!.endedAtIso).not.toBeNull();
  });

  it("falls back to elapsed time for a run that has no recorded activity", async () => {
    const { deps, clock, lifecycle, board, task } = setup();
    const run = await takeIntoWork({ taskId: task.id, projectId: "p", startStatusId: board.columns[1].id, nextStatusId: board.columns[2].id }, deps);
    lifecycle.activity.length = 0;
    clock.advance(900_000);
    expect((await completeRun({ runId: run.id }, deps)).durationSeconds).toBe(900);
  });
});
