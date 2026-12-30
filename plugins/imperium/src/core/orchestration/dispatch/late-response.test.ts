// P3D-02b (R-04, R-02, R-06): событие `dispatch.late_response` — одно на несовпадение, с причиной и ссылками; снятие блока сверки и новая блокировка
// идут через шлюз. Ожидания — литералы карточки; причины и порядок — p3d-dispatch.md §P3D-02b.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import type { ThreadSnapshot } from "../../ports/index.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { spawnPayloadHash } from "./payload-hash.ts";
import { bindObservedThread, registerDispatch, type DispatchDeps } from "./registry.ts";
import { createSpawnOutcomeHandler, runSpawn } from "./spawn-flow.ts";

let st: TestStorage;
let uow: UnitOfWork;
let deps: DispatchDeps;
let seq: number;

const REQUEST = { projectId: "p1", prompt: "сделай", providerId: "claude-code", model: "claude-sonnet-5-5", environment: { type: "project-default" as const }, title: "t" };
const HASH = spawnPayloadHash(REQUEST);
const META = { clusterId: "c1", dispatchId: "d1", assignmentId: "as1", attemptId: "at1", epoch: 3, fence: 1, payloadHash: HASH };
const FULL = { ...REQUEST, metadata: META };
const snap = (model: string | null): ThreadSnapshot => ({
  id: "th1", projectId: "p1", parentThreadId: null, lifecycleOwnerThreadId: null, providerId: "claude-code", model, status: "starting",
  failedTurn: null, title: "t", visibility: "visible", environmentId: null, archivedAt: null, deletedAt: null, imperium: { state: "dispatch", value: META },
});
const ROW = { id: "x", kind: "thread.spawn", effectClass: "mutating", targetNodeId: null, payload: FULL, dedupeKey: "dispatch:spawn:d1", correlationId: null, causationId: null, state: "inflight", attempts: 1, nextAt: null } as never;

const sql = <T>(q: string, p: (string | number)[] = []): T[] => st.port.all<T>(q, p);
const task = () => st.port.get<{ availability: string; block_reason: string | null; current_attempt_id: string | null }>("SELECT availability, block_reason, current_attempt_id FROM task WHERE id = 't1'");
const late = () => sql<{ result: string; payload: string }>("SELECT result, payload_json AS payload FROM event WHERE action = 'dispatch.late_response' ORDER BY origin_seq").map((e) => ({ result: e.result, payload: JSON.parse(e.payload) as unknown }));
const PAYLOAD = (reason: string, via: string) => ({ reason, via, attempt_id: "at1", assignment_id: "as1", epoch: 3, fence_epoch: 3, fence_attempt: 1 });

const insertAssignment = (id: string, state: string, epoch: number): void => {
  st.port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, epoch, created_at, updated_at, created_by) VALUES (?, 't1', 'pr1', 'n1', '{}', ?, ?, 1, 1, 'x')", [id, state, epoch]);
};

beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
  seq = 0;
  deps = { uow, clock: { now: () => 10_000 }, nodeId: "n1", newId: () => `id-${++seq}`, createdBy: "orchestration" };
  st.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, current_assignment_id, current_attempt_id, created_at, updated_at, created_by) VALUES ('t1', 'cm1', 'p1', 'т', 'work', 'runnable', 'as1', 'at1', 1, 1, 'x')");
  insertAssignment("as1", "active", 3);
  st.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('at1', 't1', 'as1', 1, 'n1', 3, 1, 'dispatching', 1, 1, 'x')");
  expect(registerDispatch(deps, { dispatchId: "d1", clusterId: "c1", assignmentId: "as1", attemptId: "at1", epoch: 3, fenceEpoch: 3, fenceAttempt: 1, correlationId: "cr1", payloadHash: HASH, side: "executor" }).ok).toBe(true);
  expect(runSpawn(deps, "d1", FULL).ok).toBe(true);
});
afterEach(() => st.close());

const mismatch = (): Promise<void> => createSpawnOutcomeHandler(deps)(ROW, { status: "done", value: snap("claude-opus-5-5") });

describe("dispatch.late_response: одно событие на несовпадение, с причиной и ссылками", () => {
  const CASES: readonly (readonly [string, string, () => void])[] = [
    ["stale_attempt", "задача перешла на другую попытку", () => { st.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('at2', 't1', 'as1', 2, 'n1', 3, 1, 'running', 1, 1, 'x')"); st.port.run("UPDATE task SET current_attempt_id = 'at2' WHERE id = 't1'"); }],
    ["superseded_assignment", "у задачи другое текущее назначение", () => { st.port.run("UPDATE assignment SET state = 'superseded' WHERE id = 'as1'"); insertAssignment("as2", "active", 4); st.port.run("UPDATE task SET current_assignment_id = 'as2' WHERE id = 't1'"); }],
    ["attempt_terminal", "попытка завершена", () => { st.port.run("UPDATE execution_attempt SET execution_state = 'running' WHERE id = 'at1'"); st.port.run("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'at1'"); }],
    ["stale_epoch", "epoch назначения 3→4", () => { st.port.run("UPDATE assignment SET epoch = 4 WHERE id = 'as1'"); }],
    ["stale_fence", "fence_attempt 1→2", () => { st.port.run("UPDATE execution_attempt SET fence_attempt = 2 WHERE id = 'at1'"); }],
  ];
  it.each(CASES)("ответ с расхождением модели: %s (%s) → одно событие, повторная доставка событий не добавляет", async (reason, _what, change) => {
    change();
    const before = task();
    await mismatch();
    expect(late()).toEqual([{ result: reason, payload: PAYLOAD(reason, "model_mismatch") }]);
    expect(task()).toEqual(before);
    await mismatch();
    expect(late()).toHaveLength(1);
    expect(sql("SELECT 1 FROM outbox WHERE kind = 'thread.stop'")).toHaveLength(1);
  });
  it("задачи нет → task_not_found, одно событие", async () => {
    st.port.run("DELETE FROM task WHERE id = 't1'");
    await mismatch();
    expect(late()).toEqual([{ result: "task_not_found", payload: PAYLOAD("task_not_found", "model_mismatch") }]);
  });
  it("потерянный ответ после смены fence → stale_fence, via spawn_unknown; запись unknown, попытка не тронута", async () => {
    st.port.run("UPDATE execution_attempt SET fence_attempt = 2 WHERE id = 'at1'");
    await createSpawnOutcomeHandler(deps)(ROW, { status: "unknown", reason: "timeout" });
    expect(late()).toEqual([{ result: "stale_fence", payload: PAYLOAD("stale_fence", "spawn_unknown") }]);
    expect(st.port.get("SELECT state FROM remote_dispatch WHERE dispatch_id = 'd1'")).toEqual({ state: "unknown" });
    expect(st.port.get("SELECT execution_state FROM execution_attempt WHERE id = 'at1'")).toEqual({ execution_state: "dispatching" });
  });
  it("ответ текущей работы: событий late_response нет", async () => {
    await mismatch();
    expect(late()).toEqual([]);
    expect(task()).toMatchObject({ availability: "blocked", block_reason: "model_unavailable" });
  });
});

describe("новая блокировка не затирает старшую причину (§0a.3 п.2)", () => {
  it.each([["unknown", "safe_mode"], ["unknown", "unknown_attempt_state"], ["blocked", "dependency_open"], ["waiting_decision", "approval_required"], ["paused", "paused_by_owner"]])("%s/%s сохраняется при расхождении модели текущей попытки", async (availability, reason) => {
    st.port.run("UPDATE task SET availability = ?, block_reason = ? WHERE id = 't1'", [availability!, reason!]);
    await mismatch();
    expect(task()).toMatchObject({ availability, block_reason: reason });
    expect(st.port.get("SELECT execution_state FROM execution_attempt WHERE id = 'at1'")).toEqual({ execution_state: "stopped" });
  });
  it.each(["cancelled", "accepted", "archived"])("задача в фазе %s: блокировка не пишется, попытка останавливается", async (phase) => {
    st.port.run("UPDATE task SET phase = ? WHERE id = 't1'", [phase]);
    await mismatch();
    expect(task()).toMatchObject({ availability: "runnable", block_reason: null });
    expect(st.port.get("SELECT execution_state FROM execution_attempt WHERE id = 'at1'")).toEqual({ execution_state: "stopped" });
  });
});

describe("снятие блока сверки при привязке идёт через шлюз", () => {
  const arm = (): void => {
    st.port.run("UPDATE remote_dispatch SET state = 'unknown' WHERE dispatch_id = 'd1'");
    st.port.run("UPDATE task SET availability = 'unknown', block_reason = 'unknown_attempt_state' WHERE id = 't1'");
    st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('dispatch_block:at1', ?, 1, 1, 'x')", [JSON.stringify({ availability: "runnable", block_reason: null })]);
  };
  const bind = () => bindObservedThread(deps, { dispatchId: "d1", threadNodeId: "n1", threadId: "th1", threadProjectId: "p1", source: "reconcile", threadMetadata: { state: "dispatch", value: META } });
  it("ответ относится к текущей работе: прежняя доступность возвращена", () => {
    arm();
    expect(bind().ok).toBe(true);
    expect(task()).toMatchObject({ availability: "runnable", block_reason: null });
    expect(late()).toEqual([]);
  });
  it("задача уже перешла на другую попытку: блок не снимается, событие stale_attempt via clear_escalation", () => {
    arm();
    st.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('at2', 't1', 'as1', 2, 'n1', 3, 1, 'running', 1, 1, 'x')");
    st.port.run("UPDATE task SET current_attempt_id = 'at2' WHERE id = 't1'");
    expect(bind().ok).toBe(true);
    expect(task()).toMatchObject({ availability: "unknown", block_reason: "unknown_attempt_state", current_attempt_id: "at2" });
    expect(late()).toEqual([{ result: "stale_attempt", payload: PAYLOAD("stale_attempt", "clear_escalation") }]);
  });
  it("блок той же доступности, но другой причины (safe_mode): не снимается", () => {
    arm();
    st.port.run("UPDATE task SET block_reason = 'safe_mode' WHERE id = 't1'");
    expect(bind().ok).toBe(true);
    expect(task()).toMatchObject({ availability: "unknown", block_reason: "safe_mode" });
  });
  it("блок чужой (владелец поставил паузу): не снимается", () => {
    arm();
    st.port.run("UPDATE task SET availability = 'paused', block_reason = 'paused_by_owner' WHERE id = 't1'");
    expect(bind().ok).toBe(true);
    expect(task()).toMatchObject({ availability: "paused", block_reason: "paused_by_owner" });
  });
});
