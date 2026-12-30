// T415-A: воспроизведение дефектов обработки старых попыток и поздних ответов хоста на принятом SHA adde06d9c.
// Ожидания — литералы из ADR-0005 §1 п.5, ADR-0003 §5, P3D-04 п.1, первоисточник раздел A п.3–4, 6.
// Тест «воспроизведено» = красный на принятом коде (ожидание документа нарушено). Тест «подтверждено» = зелёный.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { adapterError, type AdapterResult, type ThreadSnapshot, type ThreadsPort } from "../../ports/index.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createOutboxRepository } from "../../storage/outbox.ts";
import { createUnitOfWork, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { createDispatcher, type Dispatcher } from "../dispatcher/dispatcher.ts";
import { spawnPayloadHash } from "./payload-hash.ts";
import { bindObservedThread, registerDispatch, type DispatchDeps } from "./registry.ts";
import { createSpawnOutcomeHandler, recoverSpawningDispatches, runSpawn } from "./spawn-flow.ts";

let st: TestStorage;
let uow: UnitOfWork;
let deps: DispatchDeps;
let seq: number;
let live: Dispatcher | undefined;
const calls: string[] = [];
let reply: () => AdapterResult<ThreadSnapshot>;
/** Хук внутри ожидания ответа хоста: имитирует то, что случается с задачей, пока вызов spawn висит. */
let duringWait: () => void = () => {};

const REQUEST = { projectId: "p1", prompt: "сделай", providerId: "claude-code", model: "claude-sonnet-5-5", environment: { type: "project-default" as const }, title: "t" };
const HASH = spawnPayloadHash(REQUEST);
const META = { clusterId: "c1", dispatchId: "d1", assignmentId: "as1", attemptId: "at1", epoch: 3, fence: 1, payloadHash: HASH };
const FULL = { ...REQUEST, metadata: META };
const snap = (over: Partial<ThreadSnapshot> = {}): ThreadSnapshot => ({
  id: "th1", projectId: "p1", parentThreadId: null, lifecycleOwnerThreadId: null, providerId: "claude-code", model: "claude-sonnet-5-5", status: "starting",
  failedTurn: null, title: "t", visibility: "visible", environmentId: null, archivedAt: null, deletedAt: null, imperium: { state: "dispatch", value: META }, ...over,
});
const OPUS = () => ({ ok: true as const, value: snap({ model: "claude-opus-5-5" }) });

const threads = {
  spawnThread: async () => { calls.push("spawn"); duringWait(); return reply(); },
  stopThread: async () => (calls.push("stop"), { ok: true, value: { status: "stopping" } }),
} as unknown as ThreadsPort;

const q = {
  dispatch: () => st.port.get<{ state: string; thread_id: string | null; last_error_code: string | null }>("SELECT state, thread_id, last_error_code FROM remote_dispatch WHERE dispatch_id = 'd1'"),
  task: () => st.port.get<{ availability: string; block_reason: string | null; current_assignment_id: string | null; current_attempt_id: string | null; phase: string; priority: number }>("SELECT availability, block_reason, current_assignment_id, current_attempt_id, phase, priority FROM task WHERE id = 't1'"),
  at: (id: string) => st.port.get<{ execution_state: string; thread_id: string | null; fence_attempt: number }>("SELECT execution_state, thread_id, fence_attempt FROM execution_attempt WHERE id = ?", [id]),
  as: (id: string) => st.port.get<{ state: string; epoch: number }>("SELECT state, epoch FROM assignment WHERE id = ?", [id]),
  outbox: () => st.port.all<{ kind: string; state: string; dedupe_key: string }>("SELECT kind, state, dedupe_key FROM outbox ORDER BY created_at, id"),
  events: () => st.port.all<{ action: string; result: string }>("SELECT action, result FROM event ORDER BY origin_seq").map((e) => `${e.action}:${e.result}`),
};

const mkDispatcher = (): Dispatcher => {
  live = createDispatcher({ recoverStops: () => undefined,
    uow, outbox: createOutboxRepository(uow), clock: deps.clock, threads, federation: { sendToNode: async () => ({ ok: true, value: { delivered: true } }) },
    isReady: () => true, safeMode: () => null, onOutcome: createSpawnOutcomeHandler(deps),
  });
  live.start();
  return live;
};

const insertAssignment = (id: string, state: string, epoch: number): void => {
  st.port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, epoch, created_at, updated_at, created_by) VALUES (?, 't1', 'pr1', 'n1', '{}', ?, ?, 1, 1, 'x')", [id, state, epoch]);
};
const insertAttempt = (id: string, assignment: string, no: number, state: string): void => {
  st.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES (?, 't1', ?, ?, 'n1', 4, 1, ?, 1, 1, 'x')", [id, assignment, no, state]);
};
/** Переназначение: as1/at1 → superseded, актуальны as2/at2 (running); задача переключена на них. Выполняется в одной транзакции, как это сделал бы планировщик. */
const supersedeOld = (): void => {
  st.port.run("UPDATE assignment SET state = 'superseded' WHERE id = 'as1'");
  st.port.run("UPDATE execution_attempt SET execution_state = 'superseded' WHERE id = 'at1'");
  insertAssignment("as2", "active", 4);
  insertAttempt("at2", "as2", 2, "running");
  st.port.run("UPDATE task SET current_assignment_id = 'as2', current_attempt_id = 'at2' WHERE id = 't1'");
};
const setTask = (availability: string, reason: string | null): void => {
  st.port.run("UPDATE task SET availability = ?, block_reason = ? WHERE id = 't1'", [availability, reason]);
};
const runLate = async (): Promise<void> => {
  expect(runSpawn(deps, "d1", FULL).ok).toBe(true);
  const d = mkDispatcher();
  await d.tick();
};
const CURRENT_UNTOUCHED = { availability: "runnable", block_reason: null, current_assignment_id: "as2", current_attempt_id: "at2" };

beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
  seq = 0; calls.length = 0; live = undefined; duringWait = () => {};
  reply = () => ({ ok: true, value: snap() });
  deps = { uow, clock: { now: () => 10_000 }, nodeId: "n1", newId: () => `id-${++seq}`, createdBy: "orchestration" };
  st.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, current_assignment_id, current_attempt_id, created_at, updated_at, created_by) VALUES ('t1', 'cm1', 'p1', 'т', 'work', 'runnable', 'as1', 'at1', 1, 1, 'x')");
  insertAssignment("as1", "active", 3);
  insertAttempt("at1", "as1", 1, "dispatching");
  st.port.run("UPDATE execution_attempt SET fence_epoch = 3 WHERE id = 'at1'");
  expect(registerDispatch(deps, { dispatchId: "d1", clusterId: "c1", assignmentId: "as1", attemptId: "at1", epoch: 3, fenceEpoch: 3, fenceAttempt: 1, correlationId: "cr1", payloadHash: HASH, side: "executor" }).ok).toBe(true);
});
afterEach(() => { live?.stop(); st.close(); });

describe("A.4 (п.1) applyModelMismatch: событие d1 для СТАРОГО треда при актуальных as2/at2", () => {
  beforeEach(() => { supersedeOld(); reply = OPUS; });

  it("A4-1 текущая задача и at2 без изменений; история d1 и привязка старого треда сохранены; старый исполнитель не запускается повторно", async () => {
    await runLate();
    // История старого: диспетчер привязан, расхождение модели записано, попытка at1 осталась superseded.
    expect(q.dispatch()).toEqual({ state: "bound", thread_id: "th1", last_error_code: "ModelMismatch" });
    expect(q.at("at1")).toMatchObject({ execution_state: "superseded", thread_id: "th1" });
    expect(q.events()).toContain("dispatch.model_mismatch:ModelMismatch");
    // Предусмотренное ограничение старого исполнителя: остановка старого треда, повторного spawn нет.
    expect(q.outbox().filter((o) => o.kind === "thread.stop")).toHaveLength(1);
    expect(calls.filter((c) => c === "spawn")).toHaveLength(1);
    // ГЛАВНОЕ: текущая работа преемника не тронута.
    expect(q.task()).toMatchObject(CURRENT_UNTOUCHED);
    expect(q.at("at2")).toMatchObject({ execution_state: "running" });
    expect(q.as("as2")).toEqual({ state: "active", epoch: 4 });
  });

  it("A4-2 при paused_by_owner на задаче пауза сохраняется", async () => {
    setTask("paused", "paused_by_owner");
    await runLate();
    expect(q.task()).toMatchObject({ availability: "paused", block_reason: "paused_by_owner", current_assignment_id: "as2", current_attempt_id: "at2" });
    expect(q.at("at2")).toMatchObject({ execution_state: "running" });
  });

  it("A4-4a блокировка, поставленная для текущей работы (approval_required — эскалация владельцу), не затирается причиной старой попытки", async () => {
    setTask("waiting_decision", "approval_required");
    await runLate();
    expect(q.task()).toMatchObject({ availability: "waiting_decision", block_reason: "approval_required", current_attempt_id: "at2" });
  });

  it("A4-4b блокировка текущей (model_unavailable от собственного расхождения at2) и ответ старого с ТОЙ ЖЕ моделью: чужой ответ блокировку не снимает", async () => {
    setTask("blocked", "model_unavailable");
    reply = () => ({ ok: true, value: snap() });
    await runLate();
    expect(q.task()).toMatchObject({ availability: "blocked", block_reason: "model_unavailable", current_attempt_id: "at2" });
    expect(q.dispatch()).toMatchObject({ state: "bound", last_error_code: null });
  });
});

describe("A.4 (п.3) контрольный: действующее назначение без паузы — штатная реакция сохраняется", () => {
  it("A4-3 ModelMismatch для ТЕКУЩЕЙ попытки: stopped, model_unavailable, stop в outbox (ADR-0005 §1 п.5)", async () => {
    reply = OPUS;
    await runLate();
    expect(q.at("at1")).toMatchObject({ execution_state: "stopped", thread_id: "th1" });
    expect(q.task()).toMatchObject({ availability: "blocked", block_reason: "model_unavailable", current_attempt_id: "at1" });
    expect(q.outbox().filter((o) => o.kind === "thread.stop")).toHaveLength(1);
  });
});

describe("A.3 (п.5) право менять ТЕКУЩУЮ задачу после await хоста: устаревший ответ не меняет текущую работу", () => {
  it("A5-1 [spawn-flow.ts:115→73] смена назначения ВО ВРЕМЯ ожидания ответа (as1→as2, at1 superseded): задача не блокируется", async () => {
    reply = OPUS;
    duringWait = supersedeOld;
    await runLate();
    expect(q.task()).toMatchObject(CURRENT_UNTOUCHED);
    expect(q.at("at2")).toMatchObject({ execution_state: "running" });
  });

  it("A5-2 [spawn-flow.ts:115→73] пауза владельца ВО ВРЕМЯ ожидания ответа сохраняется", async () => {
    reply = OPUS;
    duringWait = () => setTask("paused", "paused_by_owner");
    await runLate();
    expect(q.task()).toMatchObject({ availability: "paused", block_reason: "paused_by_owner" });
  });

  it("A5-3 [spawn-flow.ts:115→73] смена fence попытки во время ожидания (fence_attempt 1→2, current_attempt_id прежний): ответ с fence=1 — поздний, задачу не меняет (ADR-0003 §5, P3D-04 п.1)", async () => {
    reply = OPUS;
    duringWait = () => { st.port.run("UPDATE execution_attempt SET fence_attempt = 2 WHERE id = 'at1'"); };
    await runLate();
    expect(q.task()).toMatchObject({ availability: "runnable", block_reason: null });
    expect(q.at("at1")).toMatchObject({ execution_state: "dispatching" });
  });

  it("A5-4 [spawn-flow.ts:115→73] смена epoch назначения во время ожидания (assignment.epoch 3→4): ответ с epoch=3 — поздний, задачу не меняет", async () => {
    reply = OPUS;
    duringWait = () => { st.port.run("UPDATE assignment SET epoch = 4 WHERE id = 'as1'"); };
    await runLate();
    expect(q.task()).toMatchObject({ availability: "runnable", block_reason: null });
    expect(q.at("at1")).toMatchObject({ execution_state: "dispatching" });
  });

  it("A5-5 [spawn-flow.ts:115→69,73] попытка стала finished во время ожидания (задача ушла дальше): блокировка не ставится", async () => {
    reply = OPUS;
    duringWait = () => { st.port.run("UPDATE execution_attempt SET execution_state = 'running' WHERE id = 'at1'"); st.port.run("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'at1'"); };
    await runLate();
    expect(q.at("at1")?.execution_state).toBe("finished");
    expect(q.task()).toMatchObject({ availability: "runnable", block_reason: null });
  });

  it("A5-6 [spawn-flow.ts:115→73] ревизия задачи изменилась во время ожидания (приоритет 0→7): штатная реакция применяется, чужая правка не теряется", async () => {
    reply = OPUS;
    duringWait = () => { st.port.run("UPDATE task SET priority = 7, rev = rev + 1 WHERE id = 't1'"); };
    await runLate();
    expect(q.task()).toMatchObject({ availability: "blocked", block_reason: "model_unavailable", priority: 7 });
  });

  it("A5-7 [spawn-flow.ts:102,85] определённый отказ (rejected) после смены назначения: задача и at2 не тронуты, at1 остаётся superseded", async () => {
    reply = () => ({ ok: false, error: adapterError("AdapterRejected", "x", { beforeCreation: true }) });
    duringWait = supersedeOld;
    await runLate();
    expect(q.dispatch()).toMatchObject({ state: "rejected", thread_id: null });
    expect(q.task()).toMatchObject(CURRENT_UNTOUCHED);
    expect(q.at("at1")?.execution_state).toBe("superseded");
    expect(q.at("at2")?.execution_state).toBe("running");
  });

  it("A5-8 [spawn-flow.ts:103,87→59] потерянный ответ (unknown) после смены назначения: at1 остаётся superseded, at2 и задача не тронуты", async () => {
    reply = () => ({ ok: false, error: adapterError("AdapterTimeout", "timeout") });
    duringWait = supersedeOld;
    await runLate();
    expect(q.dispatch()).toMatchObject({ state: "unknown" });
    expect(q.at("at1")?.execution_state).toBe("superseded");
    expect(q.at("at2")?.execution_state).toBe("running");
    expect(q.task()).toMatchObject(CURRENT_UNTOUCHED);
  });

  it("A5-9 [spawn-flow.ts:108→registry.ts bindInTx] успешный ответ (модель верна) после смены назначения: тред записан у at1, at2 и задача не тронуты", async () => {
    duringWait = supersedeOld;
    await runLate();
    expect(q.dispatch()).toMatchObject({ state: "bound", thread_id: "th1" });
    expect(q.at("at1")).toMatchObject({ execution_state: "superseded", thread_id: "th1" });
    expect(q.at("at2")).toMatchObject({ execution_state: "running", thread_id: null });
    expect(q.task()).toMatchObject(CURRENT_UNTOUCHED);
  });

  it("A5-10 [spawn-flow.ts:120] модель не отдана хостом после смены назначения: только событие, задача не тронута", async () => {
    reply = () => ({ ok: true, value: snap({ model: null }) });
    duringWait = supersedeOld;
    await runLate();
    expect(q.events()).toContain("dispatch.model_unverified:model_not_observed");
    expect(q.task()).toMatchObject(CURRENT_UNTOUCHED);
  });
});

describe("A.6 восстановление: что покрыто принятым кодом", () => {
  it("A6-1 потеря ответа хоста: unknown у записи и попытки; новый диспетчер после «перезапуска» второй spawn не делает", async () => {
    reply = () => ({ ok: false, error: adapterError("AdapterTimeout", "timeout") });
    await runLate();
    live?.stop();
    const d2 = mkDispatcher();
    await d2.tick(); await d2.tick();
    expect(calls).toEqual(["spawn"]);
    expect(q.dispatch()).toMatchObject({ state: "unknown", thread_id: null });
    expect(q.at("at1")?.execution_state).toBe("unknown");
  });

  it("A6-2 перезапуск между ответом хоста и записью исхода: spawning → unknown (reconciled); тред th1 на хосте НЕ привязывается — привязка ждёт сверки P3D-03", async () => {
    runSpawn(deps, "d1", FULL);
    const failing = createDispatcher({ recoverStops: () => undefined, uow, outbox: createOutboxRepository(uow), clock: deps.clock, threads, federation: { sendToNode: async () => ({ ok: true, value: { delivered: true } }) }, isReady: () => true, safeMode: () => null, onOutcome: () => { throw new Error("crash"); } });
    failing.start(); live = failing;
    await failing.tick();
    expect(recoverSpawningDispatches(deps)).toEqual({ ok: true, value: { toUnknown: 1, toRejected: 0 } });
    expect(q.dispatch()).toEqual({ state: "unknown", thread_id: null, last_error_code: "outcome_not_recorded" });
    expect(q.at("at1")).toMatchObject({ execution_state: "unknown", thread_id: null });
    // Идентификатор th1 в записи отсутствует: кто и когда его найдёт — вне принятого кода (reconcile.ts не слит).
    expect(q.events().some((e) => e.startsWith("dispatch.bound"))).toBe(false);
    expect(calls).toEqual(["spawn"]);
  });

  it("A6-3 привязка и проверка модели — одна единица: сбой внутри неё откатывает и привязку (bound не остаётся без проверки)", async () => {
    reply = OPUS;
    runSpawn(deps, "d1", FULL);
    let n = 0;
    const base = deps.newId;
    // Падение при постановке stop (последний шаг applyModelMismatch) — после bindInTx в той же транзакции.
    const failingDeps: DispatchDeps = { ...deps, newId: () => { const id = base(); n += 1; if (n >= 3) throw new Error("boom"); return id; } };
    const handler = createSpawnOutcomeHandler(failingDeps);
    const claimed = createOutboxRepository(uow).claim(10_000, 1);
    expect(claimed.ok).toBe(true);
    const row = claimed.ok ? claimed.value[0]! : (undefined as never);
    await expect(handler(row, { status: "done", value: snap({ model: "claude-opus-5-5" }) })).rejects.toThrow();
    expect(q.dispatch()).toMatchObject({ state: "spawning", thread_id: null });
    expect(q.at("at1")).toMatchObject({ execution_state: "dispatching", thread_id: null });
    expect(q.task()).toMatchObject({ availability: "runnable", block_reason: null });
  });

  it("A6-4 повторная доставка события thread.created после ответа: already_bound, ничего не меняется, второго события bound нет", async () => {
    runSpawn(deps, "d1", FULL);
    await mkDispatcher().tick();
    const ev = () => bindObservedThread(deps, { dispatchId: "d1", threadNodeId: "n1", threadId: "th1", threadProjectId: "p1", source: "event", observedRev: 1, threadMetadata: { state: "dispatch", value: META } });
    const rev = st.port.get<{ rev: number }>("SELECT rev FROM remote_dispatch WHERE dispatch_id='d1'");
    expect(ev()).toMatchObject({ ok: true, value: { outcome: "already_bound", changed: false } });
    expect(ev()).toMatchObject({ ok: true, value: { outcome: "already_bound", changed: false } });
    expect(st.port.get("SELECT rev FROM remote_dispatch WHERE dispatch_id='d1'")).toEqual(rev);
    expect(q.events().filter((e) => e.startsWith("dispatch.bound"))).toHaveLength(1);
  });

  it("A6-5 повторная доставка исхода spawn (onOutcome дважды) с расхождением модели: одно событие, одно намерение stop", async () => {
    reply = OPUS;
    runSpawn(deps, "d1", FULL);
    await mkDispatcher().tick();
    const handler = createSpawnOutcomeHandler(deps);
    const row = { id: "x", kind: "thread.spawn", effectClass: "mutating", targetNodeId: null, payload: FULL, dedupeKey: "dispatch:spawn:d1", correlationId: null, causationId: null, state: "done", attempts: 1, nextAt: null } as never;
    await handler(row, { status: "done", value: snap({ model: "claude-opus-5-5" }) });
    expect(q.events().filter((e) => e === "dispatch.model_mismatch:ModelMismatch")).toHaveLength(1);
    expect(q.outbox().filter((o) => o.kind === "thread.stop")).toHaveLength(1);
  });

  it("A6-6 [наблюдение, критерий не задан] повторная доставка исхода без модели: сколько событий model_unverified", async () => {
    reply = () => ({ ok: true, value: snap({ model: null }) });
    runSpawn(deps, "d1", FULL);
    await mkDispatcher().tick();
    const handler = createSpawnOutcomeHandler(deps);
    const row = { id: "x", kind: "thread.spawn", effectClass: "mutating", targetNodeId: null, payload: FULL, dedupeKey: "dispatch:spawn:d1", correlationId: null, causationId: null, state: "done", attempts: 1, nextAt: null } as never;
    await handler(row, { status: "done", value: snap({ model: null }) });
    // Фиксируем фактическое значение, ожидание документа отсутствует (ADR-0004 §2а.2 говорит лишь «не молчаливый пропуск»).
    expect(q.events().filter((e) => e === "dispatch.model_unverified:model_not_observed").length).toBeGreaterThanOrEqual(1);
  });
});
