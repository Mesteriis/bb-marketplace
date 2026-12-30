import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { createRustCore } from "../../src/adapters/bb/rust-core.ts";
import type { RustCoreDecideInput, RustCoreDecision, RustCoreTaskFact } from "../../src/core/ports/rust-core.ts";
import { buildCoreWasm } from "../support/rust-artifact.ts";

// ADR-0013 §5.1: тест, создавший экземпляр ядра, освобождает его.
const owned: { dispose(): void }[] = [];
const own = <Core extends { dispose(): void }>(core: Core): Core => (owned.push(core), core);
afterEach(() => {
  for (const core of owned.splice(0)) core.dispose();
});

// Паритет PR-05a: векторы — из ADR-0012 §2, data-schema §0a и решения T1137; ожидания — литералы.
// Через TypeScript → ABI → Rust, поэтому покрыты имена намерений, перенос полей и ворота моста.
let core: ReturnType<typeof createRustCore>;
afterAll(() => core.dispose());
beforeAll(async () => {
  const wasm = buildCoreWasm();
  core = createRustCore({ artifactPath: wasm.path });
  await core.start();
}, 120_000);

const policy = { t_ms: "1000", t_settle_ms: "500", same_failure_limit: 2, max_continuations: 3, max_nudges: 2, max_status_requests: 1, no_executor_window_ms: "3600000" };
// Другие пределы повторов: ловят перепутанные max_continuations и max_nudges.
const swapped = { ...policy, max_continuations: 3, max_nudges: 1 };

function fact(over: Partial<RustCoreTaskFact> = {}): RustCoreTaskFact {
  return {
    id: "t1",
    rev: 7,
    phase: "work",
    availability: "runnable",
    block_reason: null,
    phase_since: "0",
    independent_review: false,
    fingerprint_repeats: 0,
    dispatch: { state: "none" },
    budget_exceeded: false,
    finished_without_result_since: null,
    continuations: 0,
    ready_without_executor_since: null,
    no_executor_escalated_at: null,
    handoff_unaccepted_since: null,
    nudges: 0,
    quiet_since: null,
    status_check: { state: "none" },
    status_requests: 0,
    ...over,
  };
}

function decide(tasks: RustCoreTaskFact[], now = "1001", pol: typeof policy = policy): RustCoreDecision {
  const input: RustCoreDecideInput = { snapshot: { tasks }, signal: { kind: "evaluate" }, policy: pol, now };
  return core.call("decide", input as never) as unknown as RustCoreDecision;
}

const act = (task_id: string, intent: string, reason: string) => ({ task_id, intent, reason });
const pre = (id: string, rev: number) => ({ entity: "task", id, rev });

// --- переходы автоматов через ABI ----------------------------------------------------

it("transition: допустимые переходы каждого автомата дают целевое состояние", () => {
  expect(core.call("transition", { machine: "task", state: "inbox", event: "analysis" })).toEqual({ state: "analysis" });
  expect(core.call("transition", { machine: "attempt", state: "none", event: "queued" })).toEqual({ state: "queued" });
  expect(core.call("transition", { machine: "assignment", state: "offered", event: "accepted" })).toEqual({ state: "accepted" });
  expect(core.call("transition", { machine: "handoff", state: "unavailable", event: "awaiting_acceptance" })).toEqual({
    state: "awaiting_acceptance",
  });
});

it("transition: запрещённые пары каждого автомата — invalid_transition", () => {
  const bad: [string, string, string][] = [
    ["task", "review", "ready"],
    ["attempt", "queued", "unknown"],
    ["assignment", "offered", "active"],
    ["handoff", "accepted", "failed"],
  ];
  for (const [machine, state, event] of bad) {
    expect(() => core.call("transition", { machine, state, event } as never)).toThrow(
      expect.objectContaining({ code: "invalid_transition" }),
    );
  }
});

it("transition: неизвестная машина или состояние — unsupported_value", () => {
  expect(() => core.call("transition", { machine: "bogus", state: "inbox", event: "analysis" } as never)).toThrow(
    expect.objectContaining({ code: "unsupported_value" }),
  );
  expect(() => core.call("transition", { machine: "task", state: "nope", event: "analysis" } as never)).toThrow(
    expect.objectContaining({ code: "unsupported_value" }),
  );
});

// --- таблица «состояние → решения» ---------------------------------------------------

it("фаза ready: эскалация S2 с причиной no_executor; ожидание до T+1 — null и wakeAt", () => {
  const ready = (since: string) => fact({ phase: "ready", ready_without_executor_since: since });
  expect(decide([ready("0")], "1001")).toEqual({
    actions: [act("t1", "escalate", "no_executor")],
    wakeAt: null,
    preconditions: [pre("t1", 7)],
  });
  expect(decide([ready("0")], "1000")).toEqual({ actions: [], wakeAt: "1001", preconditions: [] });
});

it("фаза ready: retry запрещён даже при завершении без результата", () => {
  expect(decide([fact({ phase: "ready", finished_without_result_since: "0" })], "1001")).toEqual({
    actions: [],
    wakeAt: null,
    preconditions: [],
  });
});

it("фаза work: retry по S1 с причиной finished_without_result", () => {
  expect(decide([fact({ finished_without_result_since: "0", continuations: 2 })], "1001")).toEqual({
    actions: [act("t1", "retry", "finished_without_result")],
    wakeAt: null,
    preconditions: [pre("t1", 7)],
  });
});

it("фаза work: предел продолжений — эскалация max_continuations, не retry", () => {
  expect(decide([fact({ finished_without_result_since: "0", continuations: 3 })], "1001").actions).toEqual([
    act("t1", "escalate", "max_continuations"),
  ]);
});

it("S8 (T1137): тишина без фактов — request_status с wakeAt = now + T; до T — wakeAt T+1", () => {
  const quiet = fact({ quiet_since: "0" });
  expect(decide([quiet], "1001")).toEqual({
    actions: [act("t1", "request_status", "unknown_attempt_state")],
    wakeAt: "2001",
    preconditions: [pre("t1", 7)],
  });
  expect(decide([quiet], "1000")).toEqual({ actions: [], wakeAt: "1001", preconditions: [] });
});

it("S8 (T1137): факты объясняют тишину (ждёт разрешения) — wait_until с причиной и wakeAt = now + T", () => {
  expect(decide([fact({ quiet_since: "0", status_check: { state: "explained", by: "approval_required" } })], "1001")).toEqual({
    actions: [act("t1", "wait_until", "approval_required")],
    wakeAt: "2001",
    preconditions: [pre("t1", 7)],
  });
});

it("S8 (T1137): каждый факт из закрытого перечня уходит в свой wait_until и не роняет соседей", () => {
  const facts = [
    ["tool_busy", "tool_busy"],
    ["rate_limited", "rate_limited"],
    ["node_unreachable", "node_unreachable"],
    ["approval_required", "approval_required"],
  ] as const;
  for (const [by, reason] of facts) {
    const quiet = fact({ quiet_since: "0", status_check: { state: "explained", by } });
    const neighbour = fact({ id: "t2", rev: 9, budget_exceeded: true });
    expect(decide([quiet, neighbour], "1001")).toEqual({
      actions: [act("t1", "wait_until", reason), act("t2", "escalate", "budget_exceeded")],
      wakeAt: "2001",
      preconditions: [pre("t1", 7), pre("t2", 9)],
    });
  }
});

it("S8: незнакомый факт и лишний availability — unsupported_value", () => {
  for (const by of ["model_unavailable", "rate_limit", "host_unreachable"]) {
    const bogus = fact({ quiet_since: "0", status_check: { state: "explained", by: by as never } });
    expect(() => decide([bogus])).toThrow(expect.objectContaining({ code: "unsupported_value" }));
  }
  expect(() => decide([fact({ availability: "safe_mode" as never })])).toThrow(
    expect.objectContaining({ code: "unsupported_value" }),
  );
});

it("S6: срок неизвестного исхода считается от своего since, не от нуля", () => {
  const unknown = fact({ dispatch: { state: "unknown", since: "500" }, finished_without_result_since: "0" });
  expect(decide([unknown], "2500")).toEqual({ actions: [], wakeAt: "2501", preconditions: [] });
  expect(decide([unknown], "2501").actions).toEqual([act("t1", "escalate", "unknown_attempt_state")]);
});

it("S8 (T1137): проверка подтвердила, что исполнитель не работает — retry как S1, до предела", () => {
  expect(decide([fact({ quiet_since: "0", status_check: { state: "not_working" }, continuations: 2 })], "1001")).toEqual({
    actions: [act("t1", "retry", "finished_without_result")],
    wakeAt: null,
    preconditions: [pre("t1", 7)],
  });
});

it("S8 (T1137): подтверждено «не работает» и предел продолжений исчерпан — escalate max_continuations", () => {
  expect(decide([fact({ quiet_since: "0", status_check: { state: "not_working" }, continuations: 3 })], "1001").actions).toEqual([
    act("t1", "escalate", "max_continuations"),
  ]);
});

it("S8 (T1149 В2): один запрос — запрос, ожидание с wakeAt = срок + 1, затем escalate", () => {
  const quiet = (status_checks: RustCoreTaskFact["status_check"], status_requests: number) =>
    fact({ quiet_since: "0", status_check: status_checks, status_requests });
  const requested = { state: "requested", until: "2001" } as const;
  expect(decide([quiet({ state: "none" }, 0)], "1001")).toEqual({
    actions: [act("t1", "request_status", "unknown_attempt_state")],
    wakeAt: "2001",
    preconditions: [pre("t1", 7)],
  });
  expect(decide([quiet(requested, 1)], "2001")).toEqual({
    actions: [act("t1", "wait_until", "unknown_attempt_state")],
    wakeAt: "2002",
    preconditions: [pre("t1", 7)],
  });
  expect(decide([quiet(requested, 1)], "2002")).toEqual({
    actions: [act("t1", "escalate", "unknown_attempt_state")],
    wakeAt: null,
    preconditions: [pre("t1", 7)],
  });
  const two = { ...policy, max_status_requests: 2 };
  expect(decide([quiet(requested, 1)], "2002", two).actions).toEqual([
    act("t1", "request_status", "unknown_attempt_state"),
  ]);
});

it("S1: срок результата — общий T от момента завершения", () => {
  const finished = fact({ finished_without_result_since: "700" });
  expect(decide([finished], "1700")).toEqual({ actions: [], wakeAt: "1701", preconditions: [] });
  expect(decide([finished], "1701").actions).toEqual([act("t1", "retry", "finished_without_result")]);
});

it("S1, S3, S8 действуют в analysis, work и review; в ready — нет", () => {
  for (const phase of ["analysis", "work", "review"] as const) {
    const base = { phase, independent_review: true };
    expect(decide([fact({ ...base, finished_without_result_since: "0" })], "1001").actions).toEqual([
      act("t1", "retry", "finished_without_result"),
    ]);
    expect(decide([fact({ ...base, handoff_unaccepted_since: "0" })], "1001").actions).toEqual([
      act("t1", "nudge_recipient", "handoff_unaccepted"),
    ]);
    expect(decide([fact({ ...base, quiet_since: "0" })], "1001").actions).toEqual([
      act("t1", "request_status", "unknown_attempt_state"),
    ]);
  }
  const ready = { phase: "ready" as const, finished_without_result_since: "0", handoff_unaccepted_since: "0", quiet_since: "0" };
  expect(decide([fact(ready)], "1001")).toEqual({ actions: [], wakeAt: null, preconditions: [] });
});

it("review с waiting_decision/acceptance_pending: создать ревью можно, остальные запуски — нет", () => {
  const waiting = { availability: "waiting_decision", block_reason: "acceptance_pending", phase: "review" } as const;
  expect(decide([fact(waiting)], "1001").actions).toEqual([act("t1", "create_assignment", "acceptance_pending")]);
  expect(decide([fact({ ...waiting, finished_without_result_since: "0" })], "1001").actions).toEqual([]);
  // предложение замены — не запуск и воротами не гасится
  expect(decide([fact({ ...waiting, handoff_unaccepted_since: "0", nudges: 2 })], "1001").actions).toEqual([
    act("t1", "propose_replacement", "max_nudges"),
  ]);
  expect(decide([fact({ ...waiting, block_reason: "decision_pending" })], "1001").actions).toEqual([]);
  expect(decide([fact({ ...waiting, availability: "blocked" })], "1001").actions).toEqual([]);
});

it("block_reason вне словаря §0 — unsupported_value", () => {
  expect(() => decide([fact({ block_reason: "nope" })])).toThrow(expect.objectContaining({ code: "unsupported_value" }));
});

it("S1: только rate limit откладывает продолжение завершённого треда (P6B-06 п.3)", () => {
  const finished = (by: "rate_limited" | "tool_busy") =>
    fact({ finished_without_result_since: "0", status_check: { state: "explained", by } });
  expect(decide([finished("rate_limited")], "1001").actions).toEqual([act("t1", "wait_until", "rate_limited")]);
  expect(decide([finished("tool_busy")], "1001").actions).toEqual([act("t1", "retry", "finished_without_result")]);
});

it("review с независимой проверкой: новое назначение не создаётся", () => {
  expect(decide([fact({ phase: "review", phase_since: "0", independent_review: true })], "5000")).toEqual({
    actions: [],
    wakeAt: null,
    preconditions: [],
  });
});

it("S1 вместе с подтверждённым S8 — одно продолжение и одна эскалация на пределе", () => {
  const both = (continuations: number) =>
    fact({ finished_without_result_since: "0", quiet_since: "0", status_check: { state: "not_working" }, continuations });
  expect(decide([both(0)], "1001").actions).toEqual([act("t1", "retry", "finished_without_result")]);
  expect(decide([both(3)], "1001").actions).toEqual([act("t1", "escalate", "max_continuations")]);
});

it("фаза review: создание ревью S5 после T; до T — wakeAt T+1", () => {
  const review = fact({ phase: "review", phase_since: "0" });
  expect(decide([review], "1001")).toEqual({
    actions: [act("t1", "create_assignment", "acceptance_pending")],
    wakeAt: null,
    preconditions: [pre("t1", 7)],
  });
  expect(decide([review], "1000")).toEqual({ actions: [], wakeAt: "1001", preconditions: [] });
});

it("фаза review: тред ревьюера без результата — retry, а не второе назначение", () => {
  expect(decide([fact({ phase: "review", finished_without_result_since: "0", phase_since: "0" })], "1001").actions).toEqual([
    act("t1", "retry", "finished_without_result"),
  ]);
});

it("фаза work: создание ревью запрещено (только в review)", () => {
  expect(decide([fact({ phase_since: "0" })], "5000").actions).toEqual([]);
});

it("S3: ниже предела — nudge_recipient с wakeAt = now + T, с предела — propose_replacement", () => {
  expect(decide([fact({ handoff_unaccepted_since: "0", nudges: 1 })], "1001")).toEqual({
    actions: [act("t1", "nudge_recipient", "handoff_unaccepted")],
    wakeAt: "2001",
    preconditions: [pre("t1", 7)],
  });
  expect(decide([fact({ handoff_unaccepted_since: "0", nudges: 2 })], "1001")).toEqual({
    actions: [act("t1", "propose_replacement", "max_nudges")],
    wakeAt: null,
    preconditions: [pre("t1", 7)],
  });
  expect(decide([fact({ phase: "review", handoff_unaccepted_since: "0", nudges: 0 })], "1001").actions).toEqual([
    act("t1", "nudge_recipient", "handoff_unaccepted"),
  ]);
});

it("фазы inbox, accepted, archived, cancelled: ничего не выдаётся даже при всех условиях", () => {
  for (const phase of ["inbox", "accepted", "archived", "cancelled"] as const) {
    const t = fact({
      phase,
      finished_without_result_since: "0",
      fingerprint_repeats: 2,
      budget_exceeded: true,
      phase_since: "0",
      handoff_unaccepted_since: "0",
    });
    expect(decide([t], "5000")).toEqual({ actions: [], wakeAt: null, preconditions: [] });
  }
});

it("фаза analysis: S4, S6 и S7 действуют, запуски при них запрещены", () => {
  const analysis = fact({
    phase: "analysis",
    finished_without_result_since: "0",
    fingerprint_repeats: 2,
    budget_exceeded: true,
    dispatch: { state: "unknown", since: "0" },
  });
  expect(decide([analysis], "2001").actions).toEqual([
    act("t1", "escalate", "budget_exceeded"),
    act("t1", "escalate", "same_failure_limit"),
    act("t1", "escalate", "unknown_attempt_state"),
  ]);
});

it("review: непринятая передача не допускает второго назначения — только S3", () => {
  const review = (nudges: number) => fact({ phase: "review", phase_since: "0", handoff_unaccepted_since: "0", nudges });
  expect(decide([review(0)], "1001").actions).toEqual([act("t1", "nudge_recipient", "handoff_unaccepted")]);
  expect(decide([review(2)], "1001").actions).toEqual([act("t1", "propose_replacement", "max_nudges")]);
});

it("S2 (T1149 В4): окно из политики — внутри тихо, после окна снова", () => {
  const ready = fact({ phase: "ready", ready_without_executor_since: "0", no_executor_escalated_at: "0" });
  expect(decide([ready], "3600000")).toEqual({ actions: [], wakeAt: "3600001", preconditions: [] });
  expect(decide([ready], "3600001").actions).toEqual([act("t1", "escalate", "no_executor")]);
  const short = { ...policy, no_executor_window_ms: "2000" };
  expect(decide([ready], "2001", short).actions).toEqual([act("t1", "escalate", "no_executor")]);
});

// --- ворота: доступность, бюджет, неизвестный исход, предел повторов -----------------

const notRunnable = ["blocked", "waiting_decision", "needs_context", "paused", "unknown"] as const;

it("availability ≠ runnable: retry и создание ревью не выдаются", () => {
  for (const availability of notRunnable) {
    expect(decide([fact({ availability, finished_without_result_since: "0" })], "1001").actions).toEqual([]);
    expect(decide([fact({ availability, phase: "review", phase_since: "0" })], "1001").actions).toEqual([]);
    expect(
      decide([fact({ availability, quiet_since: "0", status_check: { state: "not_working" } })], "1001").actions,
    ).toEqual([]);
  }
});

it("availability ≠ runnable: напоминание, предложение замены и запрос статуса остаются", () => {
  for (const availability of notRunnable) {
    expect(decide([fact({ availability, handoff_unaccepted_since: "0", nudges: 0 })], "1001").actions).toEqual([
      act("t1", "nudge_recipient", "handoff_unaccepted"),
    ]);
    expect(decide([fact({ availability, handoff_unaccepted_since: "0", nudges: 2 })], "1001").actions).toEqual([
      act("t1", "propose_replacement", "max_nudges"),
    ]);
    expect(decide([fact({ availability, quiet_since: "0" })], "1001").actions).toEqual([
      act("t1", "request_status", "unknown_attempt_state"),
    ]);
  }
});

it("бюджет: только эскалация budget_exceeded, retry не выдаётся", () => {
  expect(decide([fact({ budget_exceeded: true, finished_without_result_since: "0" })], "1001").actions).toEqual([
    act("t1", "escalate", "budget_exceeded"),
  ]);
});

it("неизвестный исход: до T_settle×4 — ничего и wakeAt 2001; после — эскалация, без retry", () => {
  const unknown = fact({ dispatch: { state: "unknown", since: "0" }, finished_without_result_since: "0" });
  expect(decide([unknown], "2000")).toEqual({ actions: [], wakeAt: "2001", preconditions: [] });
  expect(decide([unknown], "2001").actions).toEqual([act("t1", "escalate", "unknown_attempt_state")]);
});

it("повторная ошибка S4 — эскалация same_failure_limit; один раз — ничего", () => {
  expect(decide([fact({ fingerprint_repeats: 2 })], "10").actions).toEqual([act("t1", "escalate", "same_failure_limit")]);
  expect(decide([fact({ fingerprint_repeats: 1 })], "10")).toEqual({ actions: [], wakeAt: null, preconditions: [] });
});

// --- выход: порядок, предусловия, wakeAt ------------------------------------------

it("несколько задач: действия по id задачи, предусловия только у действующих, wakeAt — минимум", () => {
  const t2 = fact({ id: "t2", rev: 9, budget_exceeded: true });
  const t1 = fact({ id: "t1", rev: 7, finished_without_result_since: "0" });
  const wait = fact({ id: "t3", rev: 4, quiet_since: "500" });
  expect(decide([t2, wait, t1], "1001")).toEqual({
    actions: [act("t1", "retry", "finished_without_result"), act("t2", "escalate", "budget_exceeded")],
    wakeAt: "1501",
    preconditions: [pre("t1", 7), pre("t2", 9)],
  });
});

it("перестановка задач не меняет выход; повтор вызова — тот же байт-в-байт выход", () => {
  const a = fact({ id: "a", fingerprint_repeats: 2, rev: 3 });
  const b = fact({ id: "b", budget_exceeded: true, rev: 11 });
  const first = decide([a, b], "5000");
  expect(decide([b, a], "5000")).toEqual(first);
  expect(decide([a, b], "5000")).toEqual(first);
});

// --- пределы повторов: поля не перепутаны ----------------------------------------

it("max_continuations и max_nudges читаются из своих полей", () => {
  // продолжений 2 < 3 → retry; при перепутанном пределе (1) было бы escalate
  expect(decide([fact({ finished_without_result_since: "0", continuations: 2 })], "1001", swapped).actions).toEqual([
    act("t1", "retry", "finished_without_result"),
  ]);
  // напоминаний 1 при пределе 1 → propose_replacement; при перепутанном пределе (3) было бы nudge_recipient
  expect(decide([fact({ handoff_unaccepted_since: "0", nudges: 1 })], "1001", swapped).actions).toEqual([
    act("t1", "propose_replacement", "max_nudges"),
  ]);
});

// --- отказы формы и политики -----------------------------------------------------

it("отказы: нет now, неизвестная фаза, дубль id, время числом, неизвестный сигнал — коды ABI", () => {
  const noNow = { snapshot: { tasks: [fact()] }, signal: { kind: "evaluate" }, policy };
  expect(() => core.call("decide", noNow as never)).toThrow(expect.objectContaining({ code: "invalid_request" }));
  expect(() => decide([fact({ phase: "nope" as never })])).toThrow(expect.objectContaining({ code: "unsupported_value" }));
  expect(() => decide([fact(), fact()])).toThrow(expect.objectContaining({ code: "invalid_request" }));
  expect(() => decide([fact({ phase_since: 0 as never })])).toThrow(expect.objectContaining({ code: "invalid_request" }));
  const badSignal = { snapshot: { tasks: [fact()] }, signal: { kind: "tick" }, policy, now: "1" };
  expect(() => core.call("decide", badSignal as never)).toThrow(expect.objectContaining({ code: "unsupported_value" }));
});

it("отказ: задача без новых полей снимка — invalid_request (обязательны)", () => {
  const required = [
    "availability",
    "block_reason",
    "finished_without_result_since",
    "no_executor_escalated_at",
    "status_requests",
  ] as const;
  for (const key of required) {
    const { [key]: _omit, ...without } = fact();
    expect(() => decide([without as never])).toThrow(expect.objectContaining({ code: "invalid_request" }));
  }
});

it("отказ: действие задачи с пустым id — invalid_request, а не действие без задачи", () => {
  expect(() => decide([fact({ id: "", fingerprint_repeats: 2 })], "10")).toThrow(
    expect.objectContaining({ code: "invalid_request" }),
  );
});

it("отказ: политика без max_status_requests или no_executor_window_ms — invalid_request (умолчаний в ядре нет)", () => {
  for (const key of ["max_status_requests", "no_executor_window_ms"] as const) {
    const { [key]: _omit, ...without } = policy;
    expect(() => decide([fact()], "10", without as never)).toThrow(expect.objectContaining({ code: "invalid_request" }));
  }
});

it("отказ: нулевые max_status_requests и no_executor_window_ms — invalid_request", () => {
  for (const bad of [{ max_status_requests: 0 }, { no_executor_window_ms: "0" }]) {
    expect(() => decide([fact()], "10", { ...policy, ...bad })).toThrow(
      expect.objectContaining({ code: "invalid_request" }),
    );
  }
});

it("wakeAt, если задан, всегда позже now — и при нулевом T", () => {
  const tasks = [
    fact({ quiet_since: "0" }),
    fact({ quiet_since: "0", status_check: { state: "requested", until: "2001" }, status_requests: 1 }),
    fact({ handoff_unaccepted_since: "0" }),
    fact({ phase: "ready", ready_without_executor_since: "0", no_executor_escalated_at: "0" }),
    fact({ finished_without_result_since: "0" }),
  ];
  for (const pol of [policy, { ...policy, t_ms: "0" }]) {
    for (const now of [0, 1, 1000, 1001, 2001, 2002, 3600000]) {
      for (const task of tasks) {
        const { wakeAt } = decide([task], String(now), pol);
        if (wakeAt !== null) expect(Number(wakeAt)).toBeGreaterThan(now);
      }
    }
  }
});

it("отказ: same_failure_limit = 0 — invalid_request (политика)", () => {
  expect(() => decide([fact()], "10", { ...policy, same_failure_limit: 0 })).toThrow(
    expect.objectContaining({ code: "invalid_request" }),
  );
});

it("ядро не запущено — core_unavailable", () => {
  const failed = own(createRustCore({ exists: () => false }));
  const input: RustCoreDecideInput = { snapshot: { tasks: [fact()] }, signal: { kind: "evaluate" }, policy, now: "10" };
  expect(() => failed.call("decide", input as never)).toThrow(expect.objectContaining({ code: "core_unavailable" }));
});

it("ключ секрета в снимке отвергается до ядра (forbidden_key)", () => {
  expect(() => decide([{ ...fact(), token: "x" } as never])).toThrow(expect.objectContaining({ code: "forbidden_key" }));
});
