// P3D-04: приём результата по владению попыткой и fencing (ADR-0003 §5). Ожидания — литералы карточки и ADR.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { compareFence } from "../../domain/invariants.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { changeCurrentWork } from "../dispatch/current-work.ts";
import { acceptResult, type AcceptDeps, type ResultEnvelope } from "./accept-result.ts";

let st: TestStorage;
let uow: UnitOfWork;
let deps: AcceptDeps;
let seq: number;

const RESULT: ResultEnvelope = { attempt_id: "at1", assignment_id: "as1", epoch: 1, fence_epoch: 1, fence_attempt: 3, outcome: "finished", correlation_id: "cr1" };
const run = (r: ResultEnvelope) => {
  const res = uow.run((tx) => acceptResult(tx, deps, r));
  if (!res.ok) throw new Error("единица работы отказала");
  return res.value;
};
const attempt = (id = "at1") => st.port.get<{ execution_state: string; late: number }>("SELECT execution_state, late FROM execution_attempt WHERE id = ?", [id]);
const task = () => st.port.get<{ phase: string; current_attempt_id: string; rev: number }>("SELECT phase, current_attempt_id, rev FROM task WHERE id = 't1'");
const campaign = () => st.port.get<{ state: string }>("SELECT state FROM campaign WHERE id = 'cm1'")?.state;
const accepted = () => st.port.all<{ result: string; confidence: string; payload: string }>("SELECT result, confidence, payload_json AS payload FROM event WHERE action = 'fencing.result_accepted' ORDER BY origin_seq").map((e) => ({ result: e.result, confidence: e.confidence, payload: JSON.parse(e.payload) as unknown }));
const rowCounts = () => ({ events: st.port.all("SELECT 1 FROM event").length, attempts: st.port.all("SELECT 1 FROM execution_attempt").length });
const events = () => st.port.all<{ result: string; confidence: string; payload: string }>("SELECT result, confidence, payload_json AS payload FROM event WHERE action = 'fencing.result_late' ORDER BY origin_seq").map((e) => ({ result: e.result, confidence: e.confidence, payload: JSON.parse(e.payload) as unknown }));
const addAttempt = (id: string, no: number, state: string, fe: number, fa: number): void => {
  st.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES (?, 't1', 'as1', ?, 'n1', ?, ?, ?, 1, 1, 'x')", [id, no, fe, fa, state]);
};

beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
  seq = 0;
  deps = { clock: { now: () => 10_000 }, nodeId: "n1", newId: () => `id-${++seq}` };
  st.port.run("INSERT INTO campaign (id, title, state, created_at, updated_at, created_by) VALUES ('cm1', 'к', 'active', 1, 1, 'x')");
  st.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, current_assignment_id, current_attempt_id, created_at, updated_at, created_by) VALUES ('t1', 'cm1', 'p1', 'т', 'work', 'runnable', 'as1', 'at1', 1, 1, 'x')");
  st.port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, epoch, created_at, updated_at, created_by) VALUES ('as1', 't1', 'pr1', 'n1', '{}', 'active', 1, 1, 1, 'x')");
  addAttempt("at1", 1, "running", 1, 3);
});
afterEach(() => st.close());

describe("acceptResult: приём только владельцем попытки", () => {
  it("всё совпало, попытка running → accepted, попытка finished, фаза задачи не тронута", () => {
    expect(run(RESULT)).toEqual({ outcome: "accepted" });
    expect(attempt()).toEqual({ execution_state: "finished", late: 0 });
    expect(task()?.phase).toBe("work");
    expect(events()).toEqual([]);
    expect(accepted()).toEqual([{ result: "accepted", confidence: "reported", payload: { attempt_id: "at1", assignment_id: "as1", epoch: 1, fence_epoch: 1, fence_attempt: 3, outcome: "finished" } }]);
  });
  it("результат failed_agent принимается и ставит failed_agent", () => {
    expect(run({ ...RESULT, outcome: "failed_agent" })).toEqual({ outcome: "accepted" });
    expect(attempt()?.execution_state).toBe("failed_agent");
  });
  it("fence=(1,2) для попытки (1,3) → late, confidence=reported, фаза не изменена, история сохранена, флаг late текущей попытки НЕ ставится (F-01)", () => {
    const before = task();
    expect(run({ ...RESULT, fence_attempt: 2 })).toEqual({ outcome: "late", reason: "stale_fence" });
    expect(attempt()).toEqual({ execution_state: "running", late: 0 });
    expect(task()).toEqual(before);
    expect(events()).toEqual([{ result: "stale_fence", confidence: "reported", payload: { reason: "stale_fence", attempt_id: "at1", assignment_id: "as1", epoch: 1, fence_epoch: 1, fence_attempt: 2, outcome: "finished" } }]);
  });
  it("fence_epoch результата не совпал с эпохой попытки → late stale_fence", () => {
    expect(run({ ...RESULT, fence_epoch: 2 })).toEqual({ outcome: "late", reason: "stale_fence" });
    expect(attempt()).toEqual({ execution_state: "running", late: 0 });
  });
  it("epoch назначения не совпал → late stale_epoch", () => {
    expect(run({ ...RESULT, epoch: 2 })).toEqual({ outcome: "late", reason: "stale_epoch" });
    expect(attempt()).toEqual({ execution_state: "running", late: 0 });
  });
  it("результат не текущей попытки (задача перешла на at2) → late stale_attempt, at2 не тронута", () => {
    addAttempt("at2", 2, "running", 1, 4);
    st.port.run("UPDATE task SET current_attempt_id = 'at2' WHERE id = 't1'");
    expect(run(RESULT)).toEqual({ outcome: "late", reason: "stale_attempt" });
    expect(attempt("at2")).toEqual({ execution_state: "running", late: 0 });
    expect(attempt("at1")?.late).toBe(1);
  });
  it("негативный: результат от попытки superseded не принимает задачу даже при совпавшем attempt.id", () => {
    st.port.run("UPDATE execution_attempt SET execution_state = 'superseded' WHERE id = 'at1'");
    expect(run(RESULT)).toEqual({ outcome: "late", reason: "attempt_terminal" });
    expect(attempt()).toEqual({ execution_state: "superseded", late: 1 });
    expect(task()?.current_attempt_id).toBe("at1");
  });
  it("состояние не допускает завершение (dispatching → finished запрещён) → late state_forbids_completion, попытка без изменений", () => {
    st.port.run("UPDATE execution_attempt SET execution_state = 'dispatching' WHERE id = 'at1'");
    expect(run(RESULT)).toEqual({ outcome: "late", reason: "state_forbids_completion" });
    expect(attempt()).toEqual({ execution_state: "dispatching", late: 0 });
    expect(events()).toHaveLength(1);
    st.port.run("UPDATE execution_attempt SET execution_state = 'running' WHERE id = 'at1'");
    expect(run({ ...RESULT, correlation_id: "cr2" })).toEqual({ outcome: "accepted" });
    expect(attempt()).toEqual({ execution_state: "finished", late: 0 });
  });
  it("попытки с таким id нет → late task_not_found (задача определяется по попытке), строк не создано", () => {
    expect(run({ ...RESULT, attempt_id: "ghost" })).toEqual({ outcome: "late", reason: "task_not_found" });
    expect(st.port.all("SELECT 1 FROM execution_attempt")).toHaveLength(1);
    expect(events()).toHaveLength(1);
  });
  it("задачи нет → late task_not_found", () => {
    st.port.run("DELETE FROM task WHERE id = 't1'");
    expect(run(RESULT)).toEqual({ outcome: "late", reason: "task_not_found" });
  });
  it("повторная доставка того же позднего результата (тот correlation_id) не добавляет событий", () => {
    run({ ...RESULT, fence_attempt: 2 });
    run({ ...RESULT, fence_attempt: 2 });
    expect(events()).toHaveLength(1);
  });
  it("повторная доставка принятого результата — no-op: duplicate, попытка {finished, late 0}, событий нет (F-01, D-2)", () => {
    run(RESULT);
    expect(run(RESULT)).toEqual({ outcome: "duplicate" });
    expect(attempt()).toEqual({ execution_state: "finished", late: 0 });
    expect(events()).toEqual([]);
    const counts = rowCounts();
    expect(run(RESULT)).toEqual({ outcome: "duplicate" });
    expect(rowCounts()).toEqual(counts);
    expect(accepted()).toHaveLength(1);
  });
  it("тот же correlation_id (cr1), но другой исход (failed_agent после finished) — не дубль: late attempt_terminal, попытка текущая — флаг не ставится, история есть", () => {
    run(RESULT);
    expect(run({ ...RESULT, outcome: "failed_agent" })).toEqual({ outcome: "late", reason: "attempt_terminal" });
    expect(attempt()).toEqual({ execution_state: "finished", late: 0 });
    expect(events()).toHaveLength(1);
  });
  it("дубль с другим fence — не дубль: late attempt_terminal (порядок причин шлюза), попытка уже завершена другим результатом", () => {
    run(RESULT);
    expect(run({ ...RESULT, fence_attempt: 2, correlation_id: "cr8" })).toEqual({ outcome: "late", reason: "attempt_terminal" });
    expect(attempt()).toEqual({ execution_state: "finished", late: 0 });
  });
  it("поддельный результат с чужим fence, затем настоящий → accepted и late=0 (проба P2 ревью)", () => {
    expect(run({ ...RESULT, fence_attempt: 2, correlation_id: "cr7" })).toEqual({ outcome: "late", reason: "stale_fence" });
    expect(run(RESULT)).toEqual({ outcome: "accepted" });
    expect(attempt()).toEqual({ execution_state: "finished", late: 0 });
  });
  it("назначение у задачи другое → late superseded_assignment, флаг у утратившей владение попытки", () => {
    st.port.run("UPDATE assignment SET state = 'superseded' WHERE id = 'as1'");
    expect(run(RESULT)).toEqual({ outcome: "late", reason: "superseded_assignment" });
    expect(attempt()).toEqual({ execution_state: "running", late: 1 });
  });
  it.each(["lost", "unknown", "stop_requested"])("приём из состояния %s допустим (§0a.2): finished", (state) => {
    st.port.run("UPDATE execution_attempt SET execution_state = ? WHERE id = 'at1'", [state]);
    expect(run(RESULT)).toEqual({ outcome: "accepted" });
    expect(attempt()).toEqual({ execution_state: "finished", late: 0 });
  });
  it("awaiting_input + finished → late state_forbids_completion (допустимо только failed_agent), флаг не ставится", () => {
    st.port.run("UPDATE execution_attempt SET execution_state = 'awaiting_input' WHERE id = 'at1'");
    expect(run(RESULT)).toEqual({ outcome: "late", reason: "state_forbids_completion" });
    expect(attempt()).toEqual({ execution_state: "awaiting_input", late: 0 });
  });
});

describe("acceptResult: владение и дубль по сохранённым связям (T597-01…03, T598-01…03)", () => {
  const addAssignment = (id: string, state: string, epoch: number): void => {
    st.port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, epoch, created_at, updated_at, created_by) VALUES (?, 't1', 'pr1', 'n1', '{}', ?, ?, 1, 1, 'x')", [id, state, epoch]);
  };
  it("конверт действующей попытки с чужим существующим назначением той же эпохи → late, у действующей попытки late=0, затем штатный результат принят с late=0", () => {
    addAssignment("as0", "superseded", 1);
    expect(run({ ...RESULT, assignment_id: "as0", correlation_id: "cr5" })).toEqual({ outcome: "late", reason: "superseded_assignment" });
    expect(attempt()).toEqual({ execution_state: "running", late: 0 });
    expect(events()).toHaveLength(1);
    expect(run(RESULT)).toEqual({ outcome: "accepted" });
    expect(attempt()).toEqual({ execution_state: "finished", late: 0 });
  });
  it("конверт с несуществующим назначением → late, действующая попытка не тронута", () => {
    expect(run({ ...RESULT, assignment_id: "nope", correlation_id: "cr5" })).toEqual({ outcome: "late", reason: "superseded_assignment" });
    expect(attempt()).toEqual({ execution_state: "running", late: 0 });
  });
  it("после принятия: другой результат с чужим назначением той же эпохи и новой корреляцией — не дубль: late с историей, попытка late=0", () => {
    run(RESULT);
    addAssignment("foreign", "superseded", 1);
    expect(run({ ...RESULT, outcome: "failed_agent", assignment_id: "foreign", correlation_id: "cr6" })).toEqual({ outcome: "late", reason: "superseded_assignment" });
    expect(attempt()).toEqual({ execution_state: "finished", late: 0 });
    expect(events()).toHaveLength(1);
  });
  it("тот же результат с чужим назначением (токены совпали, назначение другое) после принятия — не дубль", () => {
    run(RESULT);
    addAssignment("foreign", "superseded", 1);
    expect(run({ ...RESULT, assignment_id: "foreign" })).toEqual({ outcome: "late", reason: "superseded_assignment" });
  });
  it("повтор побайтно того же принятого результата после смены текущей попытки на at2 — no-op: ни события, ни late=1 у at1, at2 не тронута", () => {
    run(RESULT);
    addAttempt("at2", 2, "running", 1, 4);
    st.port.run("UPDATE task SET current_attempt_id = 'at2' WHERE id = 't1'");
    const counts = rowCounts();
    expect(run(RESULT)).toEqual({ outcome: "duplicate" });
    expect(rowCounts()).toEqual(counts);
    expect(attempt("at1")).toEqual({ execution_state: "finished", late: 0 });
    expect(attempt("at2")).toEqual({ execution_state: "running", late: 0 });
  });
  it("первый failed_agent после таймаута (попытка уже failed_agent по inferred, принятого результата нет) — не дубль: late attempt_terminal, флага нет, история есть", () => {
    st.port.run("UPDATE execution_attempt SET execution_state = 'failed_agent' WHERE id = 'at1'");
    expect(run({ ...RESULT, outcome: "failed_agent" })).toEqual({ outcome: "late", reason: "attempt_terminal" });
    expect(attempt()).toEqual({ execution_state: "failed_agent", late: 0 });
    expect(events()).toHaveLength(1);
    expect(accepted()).toEqual([]);
  });
  it("принятый результат, затем попытка заменена (superseded): повтор — duplicate, но другой результат этой попытки — late с флагом late=1", () => {
    run(RESULT);
    st.port.run("UPDATE execution_attempt SET execution_state = 'superseded' WHERE id = 'at1'");
    expect(run(RESULT)).toEqual({ outcome: "duplicate" });
    expect(run({ ...RESULT, outcome: "failed_agent", correlation_id: "cr4" })).toEqual({ outcome: "late", reason: "attempt_terminal" });
    expect(attempt()).toEqual({ execution_state: "superseded", late: 1 });
  });
});

describe("acceptResult: история не теряется между разными fence (T598-03)", () => {
  it("одна корреляция, fence (2,3) и (1,2) для (1,3): две записи, у каждой свой fence", () => {
    run({ ...RESULT, fence_epoch: 2, fence_attempt: 3 });
    run({ ...RESULT, fence_epoch: 1, fence_attempt: 2 });
    expect(events().map((e) => (e.payload as { fence_epoch: number; fence_attempt: number })).map((p) => [p.fence_epoch, p.fence_attempt])).toEqual([[2, 3], [1, 2]]);
  });
  it("повтор той же доставки с теми же fence — запись одна", () => {
    run({ ...RESULT, fence_attempt: 2 });
    run({ ...RESULT, fence_attempt: 2 });
    run({ ...RESULT, fence_attempt: 5 });
    expect(events()).toHaveLength(2);
  });
  it("разные исходы и назначения при одной корреляции — отдельные записи", () => {
    run({ ...RESULT, fence_attempt: 2 });
    run({ ...RESULT, fence_attempt: 2, outcome: "failed_agent" });
    run({ ...RESULT, fence_attempt: 2, assignment_id: "zz" });
    expect(events()).toHaveLength(3);
  });
});

describe("шлюз: недопустимый переход не записывается (мутация 38)", () => {
  it("changeCurrentWork из dispatching в finished: allow, но attemptMoved=false, состояние не меняется", () => {
    st.port.run("UPDATE execution_attempt SET execution_state = 'dispatching' WHERE id = 'at1'");
    const res = uow.run((tx) => changeCurrentWork(tx, RESULT, { attemptTo: "finished" }, 10_000));
    expect(res).toEqual({ ok: true, value: { allow: true, attemptMoved: false, blockWritten: false } });
    expect(attempt()).toEqual({ execution_state: "dispatching", late: 0 });
  });
});

describe("acceptResult: кампания и поздний результат отменённой попытки", () => {
  it("поздний результат отменённой (superseded) попытки не меняет campaign.state и задачу", () => {
    st.port.run("UPDATE campaign SET state = 'paused' WHERE id = 'cm1'");
    st.port.run("UPDATE execution_attempt SET execution_state = 'superseded' WHERE id = 'at1'");
    const before = task();
    expect(run(RESULT)).toEqual({ outcome: "late", reason: "attempt_terminal" });
    expect(campaign()).toBe("paused");
    expect(task()).toEqual(before);
  });
  it("поздний результат при cancelled-кампании не возобновляет её", () => {
    st.port.run("UPDATE campaign SET state = 'cancelled' WHERE id = 'cm1'");
    run({ ...RESULT, fence_attempt: 1 });
    expect(campaign()).toBe("cancelled");
  });
});

describe("compareFence: числовое сравнение кортежа", () => {
  it("(10,1) > (9,1), (3,10) > (3,9), равные → 0", () => {
    expect(compareFence({ epoch: 10, attempt: 1 }, { epoch: 9, attempt: 1 })).toBe(1);
    expect(compareFence({ epoch: 3, attempt: 10 }, { epoch: 3, attempt: 9 })).toBe(1);
    expect(compareFence({ epoch: 1, attempt: 3 }, { epoch: 1, attempt: 3 })).toBe(0);
  });
});
