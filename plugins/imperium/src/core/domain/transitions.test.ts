// Литеральные таблицы переходов перенесены вручную из data-schema.md §0a (T039);
// словари — из §0. Из кода домена ничего не вычисляется.
import { describe, expect, it } from "vitest";
import {
  ASSIGNMENT_STATES,
  BLOCK_REASONS,
  BLOCK_REASONS_BY_AVAILABILITY,
  EVENT_CONFIDENCE,
  EVIDENCE_LEVELS,
  EVIDENCE_RESULTS,
  EXECUTION_STATES,
  HANDOFF_STATES,
  TASK_AVAILABILITY,
  TASK_PHASES,
  isSuccess,
  legacyExecutionState,
  transitionAssignment,
  transitionAttempt,
  transitionHandoff,
  transitionTask,
  validateTaskAvailability,
} from "./index.ts";

const PHASES = ["inbox", "analysis", "ready", "work", "review", "accepted", "archived", "cancelled"];
const EXEC = [
  "none", "queued", "dispatching", "running", "awaiting_input", "stop_requested", "stopped",
  "finished", "failed_agent", "failed_infra", "lost", "unknown", "superseded",
];
const ASSIGN = ["offered", "accepted", "active", "completed", "withdrawn", "superseded"];
const HANDOFF = ["awaiting_acceptance", "accepted", "unavailable", "failed"];
const AVAIL = ["runnable", "blocked", "waiting_decision", "needs_context", "paused", "unknown"];
const REASONS = [
  "dependency_open", "decision_pending", "context_missing", "no_executor", "node_unreachable",
  "node_incompatible", "node_draining", "model_unavailable", "skill_missing", "mcp_tool_missing",
  "auth_expired", "budget_exceeded", "paused_by_owner", "paused_unverified", "unknown_attempt_state",
  "acceptance_pending", "controller_unavailable", "policy_denied", "config_violation",
  "enforcement_unavailable", "node_quarantined", "approval_required", "write_scope_conflict", "safe_mode",
];

// §0a.1
const TASK_T: Record<string, string[]> = {
  inbox: ["analysis", "cancelled", "archived"],
  analysis: ["ready", "inbox", "cancelled", "archived"],
  ready: ["work", "analysis", "cancelled", "archived"],
  work: ["review", "ready", "analysis", "cancelled"],
  review: ["accepted", "work", "analysis", "cancelled"],
  accepted: ["archived"],
  archived: [],
  cancelled: [],
};
// §0a.2
const EXEC_T: Record<string, string[]> = {
  none: ["queued"],
  queued: ["dispatching", "stop_requested", "superseded"],
  dispatching: ["running", "unknown", "failed_infra", "stop_requested", "lost", "stopped", "superseded"],
  running: ["awaiting_input", "finished", "failed_agent", "failed_infra", "lost", "stop_requested", "unknown", "stopped", "superseded"],
  awaiting_input: ["running", "stop_requested", "lost", "unknown", "failed_agent", "failed_infra", "stopped", "superseded"],
  stop_requested: ["stopped", "lost", "unknown", "finished", "failed_agent", "failed_infra", "superseded"],
  lost: ["running", "awaiting_input", "finished", "failed_agent", "failed_infra", "stopped", "unknown", "superseded"],
  unknown: ["dispatching", "running", "awaiting_input", "finished", "failed_agent", "failed_infra", "lost", "stopped", "superseded"],
  stopped: [], finished: [], failed_agent: [], failed_infra: [], superseded: [],
};
// §0a.4
const ASSIGN_T: Record<string, string[]> = {
  offered: ["accepted", "withdrawn", "superseded"],
  accepted: ["active", "withdrawn", "superseded"],
  active: ["completed", "withdrawn", "superseded"],
  completed: [], withdrawn: [], superseded: [],
};
// §0a.5
const HANDOFF_T: Record<string, string[]> = {
  awaiting_acceptance: ["accepted", "unavailable", "failed"],
  unavailable: ["awaiting_acceptance", "failed"],
  accepted: [], failed: [],
};
// §0a.3
const AVAIL_T: Record<string, string[]> = {
  runnable: [],
  blocked: [
    "dependency_open", "no_executor", "node_unreachable", "node_incompatible", "node_draining", "model_unavailable",
    "skill_missing", "mcp_tool_missing", "auth_expired", "budget_exceeded", "controller_unavailable", "policy_denied",
    "config_violation", "enforcement_unavailable", "node_quarantined", "write_scope_conflict",
  ],
  waiting_decision: ["decision_pending", "approval_required", "acceptance_pending"],
  needs_context: ["context_missing"],
  paused: ["paused_by_owner", "paused_unverified"],
  unknown: ["unknown_attempt_state", "safe_mode"],
};

type Fn = (from: never, to: never) => { ok: boolean; error?: { code: string } };

function exhaust(name: string, fn: Fn, vocab: string[], table: Record<string, string[]>) {
  it(`${name}: каждая пара словаря — по таблице §0a`, () => {
    expect(Object.keys(table).sort()).toEqual([...vocab].sort());
    let allowed = 0;
    for (const from of vocab) {
      for (const to of vocab) {
        const r = fn(from as never, to as never);
        if (table[from]?.includes(to)) {
          expect(r.ok, `${from}>${to}`).toBe(true);
          allowed += 1;
        } else {
          expect(r.ok, `${from}>${to}`).toBe(false);
          expect(r.error?.code, `${from}>${to}`).toBe("transition_denied");
        }
      }
    }
    expect(allowed).toBe(Object.values(table).reduce((s, l) => s + l.length, 0));
  });
}

describe("словари §0 (литералы)", () => {
  it("состояния и фазы", () => {
    expect([...TASK_PHASES]).toEqual(PHASES);
    expect([...EXECUTION_STATES]).toEqual(EXEC);
    expect([...ASSIGNMENT_STATES]).toEqual(ASSIGN);
    expect([...HANDOFF_STATES]).toEqual(HANDOFF);
    expect([...TASK_AVAILABILITY]).toEqual(AVAIL);
  });
  it("24 причины блокировки", () => {
    expect(REASONS).toHaveLength(24);
    expect([...BLOCK_REASONS]).toEqual(REASONS);
  });
  it("evidence и confidence", () => {
    expect([...EVIDENCE_LEVELS]).toEqual(["claimed", "found_in_code", "verified_by_run", "unverified"]);
    expect([...EVIDENCE_RESULTS]).toEqual(["pass", "fail", "not_run", "blocked", "inconclusive"]);
    expect([...EVENT_CONFIDENCE]).toEqual(["observed", "reported", "reconciled", "inferred", "coalesced"]);
  });
});

describe("автоматы §0a", () => {
  exhaust("task.phase", transitionTask as Fn, PHASES, TASK_T);
  exhaust("execution_state", transitionAttempt as Fn, EXEC, EXEC_T);
  exhaust("assignment.state", transitionAssignment as Fn, ASSIGN, ASSIGN_T);
  exhaust("handoff.state", transitionHandoff as Fn, HANDOFF, HANDOFF_T);

  it("обязательные пары карточки разрешены", () => {
    for (const [f, t] of [["dispatching", "stopped"], ["running", "stopped"], ["unknown", "dispatching"], ["awaiting_input", "unknown"], ["lost", "running"]] as const) {
      expect(transitionAttempt(f, t).ok, `${f}>${t}`).toBe(true);
    }
    expect(transitionTask("work", "analysis").ok).toBe(true);
    expect(transitionTask("review", "analysis").ok).toBe(true);
  });
  it("запрещённые пары карточки", () => {
    for (const f of ["finished", "failed_agent", "stopped"] as const) {
      expect(transitionAttempt(f, "superseded")).toMatchObject({ ok: false, error: { code: "transition_denied" } });
    }
    expect(transitionAttempt("queued", "unknown").ok).toBe(false);
    expect(transitionTask("review", "ready").ok).toBe(false);
    expect(transitionTask("accepted", "work")).toMatchObject({ ok: false, error: { code: "transition_denied" } });
  });
  it("значение вне словаря — invalid_state", () => {
    expect(transitionTask("done" as never, "work")).toMatchObject({ ok: false, error: { code: "invalid_state" } });
    expect(transitionTask("work", "done" as never)).toMatchObject({ ok: false, error: { code: "invalid_state" } });
    expect(transitionAttempt("none", "succeeded" as never)).toMatchObject({ ok: false, error: { code: "invalid_state" } });
    for (const key of ["__proto__", "toString", "constructor", "hasOwnProperty"]) {
      expect(transitionTask(key as never, "work")).toMatchObject({ ok: false, error: { code: "invalid_state" } });
    }
  });
  it("успешный переход возвращает from и to", () => {
    expect(transitionTask("ready", "work")).toEqual({ ok: true, value: { from: "ready", to: "work" } });
  });
  it("archived и cancelled не успех; accepted — успех", () => {
    for (const p of PHASES) expect(isSuccess(p as never), p).toBe(p === "accepted");
  });
});

describe("availability и block_reason §0a.3", () => {
  it("множества причин совпадают с литералом и разбивают словарь без пересечений", () => {
    expect(BLOCK_REASONS_BY_AVAILABILITY).toEqual(AVAIL_T);
    const union = Object.values(AVAIL_T).flat();
    expect(union).toHaveLength(24);
    expect(new Set(union).size).toBe(24);
    expect([...union].sort()).toEqual([...REASONS].sort());
  });
  it("перебор пар (availability × причина ∪ пусто)", () => {
    for (const a of AVAIL) {
      const allowed = AVAIL_T[a] ?? [];
      const emptyOk = a === "runnable";
      for (const empty of [null, undefined, ""]) {
        const r = validateTaskAvailability(a as never, empty);
        expect(r.ok, `${a}/пусто`).toBe(emptyOk);
        if (!emptyOk) expect(r.ok ? "" : r.error.code).toBe("block_reason_required");
      }
      for (const reason of REASONS) {
        const r = validateTaskAvailability(a as never, reason);
        expect(r.ok, `${a}/${reason}`).toBe(allowed.includes(reason));
        if (!r.ok) {
          expect(r.error.code, `${a}/${reason}`).toBe(a === "runnable" ? "block_reason_forbidden" : "block_reason_mismatch");
        }
      }
    }
  });
  it("значения вне словаря — invalid_state", () => {
    expect(validateTaskAvailability("bogus" as never, null)).toMatchObject({ ok: false, error: { code: "invalid_state" } });
    expect(validateTaskAvailability("blocked", "bogus")).toMatchObject({ ok: false, error: { code: "invalid_state" } });
    expect(validateTaskAvailability("toString" as never, null)).toMatchObject({ ok: false, error: { code: "invalid_state" } });
    expect(validateTaskAvailability("blocked", "toString")).toMatchObject({ ok: false, error: { code: "invalid_state" } });
  });
});

describe("соответствие старых значений ADR-0003/0005", () => {
  it("пять литеральных пар", () => {
    expect(legacyExecutionState("created")).toEqual(["queued"]);
    expect(legacyExecutionState("waiting")).toEqual(["awaiting_input"]);
    expect(legacyExecutionState("stopping")).toEqual(["stop_requested"]);
    expect(legacyExecutionState("succeeded")).toEqual(["finished"]);
    expect(legacyExecutionState("abandoned")).toEqual(["superseded"]);
  });
  it("failed раскрывается в два значения, неизвестное и прототипные ключи — null", () => {
    expect(legacyExecutionState("failed")).toEqual(["failed_agent", "failed_infra"]);
    for (const k of ["nope", "toString", "__proto__", "constructor", "Created"]) expect(legacyExecutionState(k), k).toBeNull();
  });
});
