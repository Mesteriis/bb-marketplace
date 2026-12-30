// P3D-02b: чистое правило «можно ли менять текущую работу после ожидания хоста». Ожидания — литералы карточки
// (p3d-dispatch.md, P3D-02b) и data-schema.md §0a.3; проверяемые функции для вычисления ожиданий не вызываются.
import { describe, expect, it, onTestFinished } from "vitest";
import { authorizeCurrentWork, blockPrecedence, changeCurrentWork, type CurrentWorkFacts } from "./current-work.ts";
import { createHarness } from "../../../../tests/support/dispatch-harness.ts";
import { bindInTx, readDispatch, recordLateResponse, responseOf } from "./registry.ts";

const GOOD: CurrentWorkFacts = {
  write: { kind: "result" },
  task: { phase: "work", id: "t1", rev: 5, current_attempt_id: "at1", current_assignment_id: "as1", availability: "runnable", block_reason: null },
  attempt: { id: "at1", state: "dispatching", assignment_id: "as1", fence_epoch: 3, fence_attempt: 1 },
  assignment: { id: "as1", state: "active", epoch: 3 },
  response: { attempt_id: "at1", assignment_id: "as1", epoch: 3, fence_epoch: 3, fence_attempt: 1 },
};
const with_ = (over: { task?: Partial<CurrentWorkFacts["task"] & object>; attempt?: Partial<NonNullable<CurrentWorkFacts["attempt"]>> | null; assignment?: Partial<NonNullable<CurrentWorkFacts["assignment"]>> | null; response?: Partial<CurrentWorkFacts["response"]> }): CurrentWorkFacts => ({
  write: GOOD.write,
  task: GOOD.task === null ? null : { ...GOOD.task, ...over.task },
  attempt: over.attempt === null ? null : { ...GOOD.attempt!, ...over.attempt },
  assignment: over.assignment === null ? null : { ...GOOD.assignment!, ...over.assignment },
  response: { ...GOOD.response, ...over.response },
});

describe("authorizeCurrentWork: отказные причины в фиксированном порядке", () => {
  it("совпадающие факты → allow", () => {
    expect(authorizeCurrentWork(GOOD)).toEqual({ allow: true });
  });
  it("задачи нет → task_not_found", () => {
    expect(authorizeCurrentWork({ ...GOOD, task: null })).toEqual({ allow: false, reason: "task_not_found" });
  });
  it("текущая попытка задачи другая → stale_attempt", () => {
    expect(authorizeCurrentWork(with_({ task: { current_attempt_id: "at2" } }))).toEqual({ allow: false, reason: "stale_attempt" });
  });
  it("записи попытки нет → stale_attempt", () => {
    expect(authorizeCurrentWork(with_({ attempt: null }))).toEqual({ allow: false, reason: "stale_attempt" });
  });
  it("текущее назначение задачи другое → superseded_assignment", () => {
    expect(authorizeCurrentWork(with_({ task: { current_assignment_id: "as2" } }))).toEqual({ allow: false, reason: "superseded_assignment" });
  });
  it("попытка принадлежит другому назначению → superseded_assignment", () => {
    expect(authorizeCurrentWork(with_({ attempt: { assignment_id: "as9" } }))).toEqual({ allow: false, reason: "superseded_assignment" });
  });
  it("назначения нет → superseded_assignment", () => {
    expect(authorizeCurrentWork(with_({ assignment: null }))).toEqual({ allow: false, reason: "superseded_assignment" });
  });
  it.each(["completed", "withdrawn", "superseded"])("назначение %s не допускает перехода → superseded_assignment", (state) => {
    expect(authorizeCurrentWork(with_({ assignment: { state } }))).toEqual({ allow: false, reason: "superseded_assignment" });
  });
  it.each(["offered", "accepted", "active"])("живое назначение %s допускает", (state) => {
    expect(authorizeCurrentWork(with_({ assignment: { state } }))).toEqual({ allow: true });
  });
  it.each(["stopped", "finished", "failed_agent", "failed_infra", "superseded"])("терминальная попытка %s → attempt_terminal", (state) => {
    expect(authorizeCurrentWork(with_({ attempt: { state } }))).toEqual({ allow: false, reason: "attempt_terminal" });
  });
  it.each(["none", "queued", "dispatching", "running", "awaiting_input", "stop_requested", "lost", "unknown"])("нетерминальная попытка %s допускает", (state) => {
    expect(authorizeCurrentWork(with_({ attempt: { state } }))).toEqual({ allow: true });
  });
  it.each(["", "Running", "retired"])("незнакомое состояние попытки «%s» → attempt_terminal (fail-closed)", (state) => {
    expect(authorizeCurrentWork(with_({ attempt: { state } }))).toEqual({ allow: false, reason: "attempt_terminal" });
  });
  it("epoch назначения 4, в ответе 3 → stale_epoch", () => {
    expect(authorizeCurrentWork(with_({ assignment: { epoch: 4 } }))).toEqual({ allow: false, reason: "stale_epoch" });
  });
  it("fence_attempt попытки 2, в ответе 1 → stale_fence", () => {
    expect(authorizeCurrentWork(with_({ attempt: { fence_attempt: 2 } }))).toEqual({ allow: false, reason: "stale_fence" });
  });
  it("fence_epoch попытки 4, в ответе 3 → stale_fence", () => {
    expect(authorizeCurrentWork(with_({ attempt: { fence_epoch: 4 } }))).toEqual({ allow: false, reason: "stale_fence" });
  });
  it("порядок: несколько несовпадений → первая причина списка", () => {
    const all = with_({ task: { current_attempt_id: "at2", current_assignment_id: "as2" }, attempt: { state: "finished", fence_attempt: 9 }, assignment: { epoch: 9 } });
    expect(authorizeCurrentWork(all)).toEqual({ allow: false, reason: "stale_attempt" });
    expect(authorizeCurrentWork(with_({ task: { current_assignment_id: "as2" }, attempt: { state: "finished", fence_attempt: 9 }, assignment: { epoch: 9 } }))).toEqual({ allow: false, reason: "superseded_assignment" });
    expect(authorizeCurrentWork(with_({ attempt: { state: "finished", fence_attempt: 9 }, assignment: { epoch: 9 } }))).toEqual({ allow: false, reason: "attempt_terminal" });
    expect(authorizeCurrentWork(with_({ attempt: { fence_attempt: 9 }, assignment: { epoch: 9 } }))).toEqual({ allow: false, reason: "stale_epoch" });
  });
  it("чистота: одинаковые факты → одинаковый результат, факты не изменяются", () => {
    const facts = with_({ attempt: { fence_attempt: 2 } });
    const snapshot = JSON.stringify(facts);
    expect(authorizeCurrentWork(facts)).toEqual(authorizeCurrentWork(JSON.parse(snapshot) as CurrentWorkFacts));
    expect(JSON.stringify(facts)).toBe(snapshot);
  });
  it("таблица комбинаций: allow только когда совпадает всё и нет ни одного отказного признака (ложного allow нет)", () => {
    const tasks = [null, GOOD.task, { ...GOOD.task!, current_attempt_id: "at2" }, { ...GOOD.task!, current_assignment_id: "as2" }];
    const attempts = [null, GOOD.attempt, { ...GOOD.attempt!, state: "finished" }, { ...GOOD.attempt!, state: "superseded" }, { ...GOOD.attempt!, assignment_id: "as2" }, { ...GOOD.attempt!, fence_attempt: 2 }, { ...GOOD.attempt!, fence_epoch: 4 }];
    const assignments = [null, GOOD.assignment, { ...GOOD.assignment!, state: "superseded" }, { ...GOOD.assignment!, state: "completed" }, { ...GOOD.assignment!, epoch: 4 }];
    const responses = [GOOD.response, { ...GOOD.response, attempt_id: "at0" }, { ...GOOD.response, assignment_id: "as0" }, { ...GOOD.response, epoch: 2 }, { ...GOOD.response, fence_epoch: 2 }, { ...GOOD.response, fence_attempt: 0 }];
    let total = 0;
    let allowed = 0;
    for (const task of tasks) for (const attempt of attempts) for (const assignment of assignments) for (const response of responses) {
      total += 1;
      const r = authorizeCurrentWork({ write: GOOD.write, task, attempt, assignment, response });
      if (r.allow) {
        allowed += 1;
        // Единственная допустимая комбинация — все пять значений «хороши».
        expect(task).toBe(GOOD.task);
        expect(attempt).toBe(GOOD.attempt);
        expect(assignment).toBe(GOOD.assignment);
        expect(response).toBe(GOOD.response);
      }
    }
    expect(total).toBe(4 * 7 * 5 * 6);
    expect(allowed).toBe(1);
  });
});

describe("blockPrecedence: старшинство data-schema.md §0a.3 п.2", () => {
  // Литерал таблицы §0a.3: (availability, block_reason) от старшей причины к младшей. Пауза › unknown › waiting_decision › blocked › needs_context.
  const ORDER: readonly (readonly [string, string])[] = [
    ["paused", "paused_by_owner"], ["paused", "paused_unverified"],
    ["unknown", "unknown_attempt_state"], ["unknown", "safe_mode"],
    ["waiting_decision", "approval_required"], ["waiting_decision", "decision_pending"], ["waiting_decision", "acceptance_pending"],
    ["blocked", "dependency_open"], ["blocked", "no_executor"], ["blocked", "node_unreachable"], ["blocked", "node_incompatible"], ["blocked", "node_draining"],
    ["blocked", "model_unavailable"], ["blocked", "skill_missing"], ["blocked", "mcp_tool_missing"], ["blocked", "auth_expired"], ["blocked", "budget_exceeded"],
    ["blocked", "controller_unavailable"], ["blocked", "policy_denied"], ["blocked", "config_violation"], ["blocked", "enforcement_unavailable"],
    ["blocked", "node_quarantined"], ["blocked", "write_scope_conflict"],
    ["needs_context", "context_missing"],
  ];
  const st = (i: number) => ({ availability: ORDER[i]![0], block_reason: ORDER[i]![1] });
  const none = { availability: "runnable", block_reason: null };

  it("таблица содержит все 24 причины словаря ровно по разу", () => {
    expect(ORDER).toHaveLength(24);
    expect(new Set(ORDER.map((o) => o[1])).size).toBe(24);
  });
  it("каждая пара «текущая × предлагаемая» (24×24): replace только если предлагаемая СТРОГО старше", () => {
    for (let c = 0; c < ORDER.length; c++) for (let p = 0; p < ORDER.length; p++) {
      expect(blockPrecedence(st(c), st(p)), `${ORDER[c]![1]} × ${ORDER[p]![1]}`).toBe(p < c ? "replace" : "keep");
    }
  });
  it("нет блокировки: любая причина записывается, а «готова» ничего не снимает", () => {
    for (let p = 0; p < ORDER.length; p++) expect(blockPrecedence(none, st(p))).toBe("replace");
    for (let c = 0; c < ORDER.length; c++) expect(blockPrecedence(st(c), none)).toBe("keep");
    expect(blockPrecedence(none, none)).toBe("keep");
  });
  it.each([
    ["model_unavailable не затирает safe_mode (R-05)", { availability: "unknown", block_reason: "safe_mode" }, { availability: "blocked", block_reason: "model_unavailable" }, "keep"],
    ["model_unavailable не затирает unknown_attempt_state", { availability: "unknown", block_reason: "unknown_attempt_state" }, { availability: "blocked", block_reason: "model_unavailable" }, "keep"],
    ["model_unavailable не затирает dependency_open", { availability: "blocked", block_reason: "dependency_open" }, { availability: "blocked", block_reason: "model_unavailable" }, "keep"],
    ["unknown_attempt_state затирает model_unavailable", { availability: "blocked", block_reason: "model_unavailable" }, { availability: "unknown", block_reason: "unknown_attempt_state" }, "replace"],
    ["пауза без причины (несогласованная строка) остаётся паузой", { availability: "paused", block_reason: null }, { availability: "unknown", block_reason: "safe_mode" }, "keep"],
  ] as const)("%s", (_n, current, proposed, expected) => {
    expect(blockPrecedence(current, proposed)).toBe(expected);
  });
});

function runningTask(phase: string, availability: string, reason: string | null) {
  const h = createHarness();
  onTestFinished(() => h.close());
  h.st.port.run("UPDATE task SET phase=?,availability=?,block_reason=?", [phase, availability, reason]);
  h.st.port.run("UPDATE execution_attempt SET execution_state='running'");
  return h;
}

describe("P3D-02c • R18-05", () => {
  it.each([
    ["cancelled", "runnable", null, "task_closed"],
    ["accepted", "runnable", null, "task_closed"],
    ["archived", "runnable", null, "task_closed"],
    ["work", "paused", "paused_by_owner", "task_paused"],
  ] as const)("T529 ОСОБО %s/%s — результат только в истории", (phase, availability, reason, refusal) => {
    const h = runningTask(phase, availability, reason);
    const before = h.one("SELECT * FROM task");
    const result = h.uow.run(tx => {
      const row = readDispatch(tx, "d1")!;
      const decision = changeCurrentWork(tx, responseOf(row), { kind: "result", attemptTo: "finished" }, 1);
      if (!decision.allow) recordLateResponse(tx, h.deps, row, row.rev, decision.reason, "result");
      return decision;
    });
    expect(result).toMatchObject({ ok: true, value: { allow: false, reason: refusal } });
    expect(h.one("SELECT * FROM task")).toEqual(before);
    expect(h.one("SELECT execution_state FROM execution_attempt")).toEqual({ execution_state: "running" });
    expect(h.sql("SELECT json_extract(payload_json,'$.reason') reason FROM event WHERE action='dispatch.late_response'")).toEqual([{ reason: refusal }]);
  });

  it("принимает результат открытой задачи", () => {
    const h = runningTask("work", "runnable", null);
    expect(h.uow.run(tx => changeCurrentWork(tx, GOOD.response, { kind: "result", attemptTo: "finished" }, 1))).toMatchObject({ value: { allow: true } });
    expect(h.one("SELECT execution_state FROM execution_attempt")).toEqual({ execution_state: "finished" });
  });

  it("история разрешена даже без задачи, привязка сохраняется после отмены", () => {
    expect(authorizeCurrentWork({ ...GOOD, task: null, write: { kind: "history" } })).toEqual({ allow: true });
    const h = runningTask("cancelled", "runnable", null);
    h.st.port.run("UPDATE remote_dispatch SET state='spawning'");
    expect(h.uow.run(tx => bindInTx(tx, h.deps, { dispatchId: "d1", threadNodeId: "n1", threadId: "th1", source: "spawn_response", threadMetadata: { state: "absent" } }))).toMatchObject({ value: { outcome: "bound" } });
    expect(h.one("SELECT phase FROM task")).toEqual({ phase: "cancelled" });
    expect(h.one("SELECT thread_id FROM execution_attempt")).toEqual({ thread_id: "th1" });
  });

  it.each([
    ["cancelled", 1, { allow: false, reason: "task_closed" }, "running"],
    ["cancelled", 2, { allow: false, reason: "task_closed" }, "running"],
    ["work", 2, { allow: false, reason: "stale_fence" }, "running"],
    ["work", 1, { allow: true }, "unknown"],
  ] as const)("эскалация %s, fence %i", (phase, fence_attempt, decision, execution_state) => {
    const h = runningTask(phase, "paused", "paused_by_owner");
    const before = h.one("SELECT * FROM task");
    expect(h.uow.run(tx => changeCurrentWork(tx, { ...GOOD.response, fence_attempt }, {
      kind: "escalation", attemptTo: "unknown", block: { availability: "unknown", reason: "unknown_attempt_state" },
    }, 1))).toMatchObject({ value: decision });
    expect(h.one("SELECT * FROM task")).toEqual(before);
    expect(h.one("SELECT execution_state FROM execution_attempt")).toEqual({ execution_state });
  });
});

it("пауза уступает устаревшему fence результата и сохраняется после отказа", () => {
  const facts = with_({ task: { availability: "paused", block_reason: "paused_unverified" }, response: { fence_epoch: 2 } });
  expect(authorizeCurrentWork(facts)).toEqual({ allow: false, reason: "stale_fence" });
  expect(authorizeCurrentWork({ ...facts, response: GOOD.response })).toEqual({ allow: false, reason: "task_paused" });
});

it("T730-01 m12: finished без kind остаётся результатом при паузе", () => {
  const h = runningTask("work", "paused", "paused_by_owner");
  expect(h.uow.run(tx => changeCurrentWork(tx, GOOD.response, { attemptTo: "finished" }, 7)))
    .toMatchObject({ ok: true, value: { allow: false, reason: "task_paused" } });
  expect(h.one("SELECT execution_state FROM execution_attempt")).toEqual({ execution_state: "running" });
});
