import { describe, expect, it } from "vitest";
import { statusLabel, type TaskStatusInput } from "./status-label.ts";

const base: TaskStatusInput = {
  phase: "work",
  availability: "runnable",
  executionState: "none",
  blockReason: null,
  reviewComplete: false,
  evidenceComplete: false,
};
const task = (patch: Partial<TaskStatusInput>): TaskStatusInput => ({ ...base, ...patch });

// One test per item of data-schema.md §0b.2; expectations are literals.
describe("statusLabel — priority of §0b.2", () => {
  it("1a. availability=unknown → «Состояние неизвестно», even with running", () => {
    expect(statusLabel(task({ availability: "unknown", blockReason: "unknown_attempt_state" }))).toBe("Состояние неизвестно");
    expect(statusLabel(task({ availability: "unknown", blockReason: "safe_mode", executionState: "running" }))).toBe("Состояние неизвестно");
  });
  it("1b. execution_state=unknown → «Состояние неизвестно», even with running-like availability", () => {
    expect(statusLabel(task({ executionState: "unknown" }))).toBe("Состояние неизвестно");
    expect(statusLabel(task({ phase: "review", availability: "blocked", blockReason: "policy_denied", executionState: "unknown" }))).toBe("Состояние неизвестно");
  });
  it("2. execution_state=lost → «Связь потеряна»", () => {
    expect(statusLabel(task({ executionState: "lost" }))).toBe("Связь потеряна");
    expect(statusLabel(task({ availability: "paused", blockReason: "paused_by_owner", executionState: "lost" }))).toBe("Связь потеряна");
  });
  it("3a. paused_by_owner → «Приостановлено владельцем», also with running", () => {
    expect(statusLabel(task({ availability: "paused", blockReason: "paused_by_owner" }))).toBe("Приостановлено владельцем");
    expect(statusLabel(task({ availability: "paused", blockReason: "paused_by_owner", executionState: "running" }))).toBe("Приостановлено владельцем");
  });
  it("3b. paused_unverified → «Приостановлено (не подтверждено)»", () => {
    expect(statusLabel(task({ availability: "paused", blockReason: "paused_unverified" }))).toBe("Приостановлено (не подтверждено)");
  });
  it("3c. paused without a reason → «Приостановлена»", () => {
    expect(statusLabel(task({ availability: "paused" }))).toBe("Приостановлена");
  });
  it("4. blocked → «Заблокировано», also with running and with review", () => {
    expect(statusLabel(task({ availability: "blocked", blockReason: "dependency_open" }))).toBe("Заблокировано");
    expect(statusLabel(task({ availability: "blocked", blockReason: "node_unreachable", executionState: "running" }))).toBe("Заблокировано");
    expect(statusLabel(task({ availability: "blocked", blockReason: "policy_denied", phase: "review", reviewComplete: true, evidenceComplete: true }))).toBe("Заблокировано");
  });
  it("5. review + acceptance_pending → «Проверка не выполнена», before «Ожидает решения»", () => {
    expect(statusLabel(task({ phase: "review", availability: "waiting_decision", blockReason: "acceptance_pending" }))).toBe("Проверка не выполнена");
  });
  it("6. waiting_decision → «Ожидает решения» (outside review, or another reason)", () => {
    expect(statusLabel(task({ availability: "waiting_decision", blockReason: "decision_pending" }))).toBe("Ожидает решения");
    expect(statusLabel(task({ availability: "waiting_decision", blockReason: "acceptance_pending" }))).toBe("Ожидает решения");
    expect(statusLabel(task({ phase: "review", availability: "waiting_decision", blockReason: "approval_required" }))).toBe("Ожидает решения");
  });
  it("7. needs_context → «Нужен контекст», before running", () => {
    expect(statusLabel(task({ availability: "needs_context", blockReason: "context_missing", executionState: "running" }))).toBe("Нужен контекст");
  });
  it("8. review и accepted решает этап и при идущей попытке (D1104); unknown, lost, пауза, блокировка и ожидание решения выше", () => {
    const sent = { phase: "review", executionState: "running" } as const;
    expect(statusLabel(task(sent))).toBe("Проверка не выполнена");
    expect(statusLabel(task({ ...sent, reviewComplete: true, evidenceComplete: true }))).toBe("Готов к приёмке");
    expect(statusLabel(task({ phase: "accepted", executionState: "running" }))).toBe("Принято");
    expect(statusLabel(task({ ...sent, availability: "unknown", blockReason: "safe_mode" }))).toBe("Состояние неизвестно");
    expect(statusLabel(task({ phase: "accepted", executionState: "lost" }))).toBe("Связь потеряна");
    expect(statusLabel(task({ ...sent, availability: "paused" }))).toBe("Приостановлена");
    expect(statusLabel(task({ ...sent, availability: "blocked", blockReason: "policy_denied" }))).toBe("Заблокировано");
    expect(statusLabel(task({ ...sent, availability: "waiting_decision", blockReason: "decision_pending" }))).toBe("Ожидает решения");
  });
  it("9. running → «В работе» в остальных этапах", () => {
    expect(statusLabel(task({ executionState: "running" }))).toBe("В работе");
    expect(statusLabel(task({ phase: "ready", executionState: "running" }))).toBe("В работе");
  });
  it("8а. review: both flags → «Готов к приёмке»; either missing → «Проверка не выполнена»", () => {
    expect(statusLabel(task({ phase: "review", reviewComplete: true, evidenceComplete: true }))).toBe("Готов к приёмке");
    expect(statusLabel(task({ phase: "review" }))).toBe("Проверка не выполнена");
    expect(statusLabel(task({ phase: "review", reviewComplete: true }))).toBe("Проверка не выполнена");
    expect(statusLabel(task({ phase: "review", evidenceComplete: true }))).toBe("Проверка не выполнена");
  });

  it("проверку прочитать не удалось — «Состояние неизвестно», а не «готов»; прежние правила выше по порядку действуют (D1099)", () => {
    expect(statusLabel(task({ phase: "review", reviewComplete: null, evidenceComplete: true }))).toBe("Состояние неизвестно");
    expect(statusLabel(task({ phase: "review", availability: "blocked", blockReason: "policy_denied", reviewComplete: null }))).toBe("Заблокировано");
    expect(statusLabel(task({ phase: "work", reviewComplete: null }))).toBe(statusLabel(task({ phase: "work" })));
  });
  it("10. otherwise the phase label", () => {
    expect(statusLabel(task({ phase: "inbox" }))).toBe("Входящие");
    expect(statusLabel(task({ phase: "analysis" }))).toBe("Анализ");
    expect(statusLabel(task({ phase: "ready", availability: "runnable" }))).toBe("Готово к работе");
    expect(statusLabel(task({ phase: "accepted" }))).toBe("Принято");
    expect(statusLabel(task({ phase: "archived" }))).toBe("Архив");
    expect(statusLabel(task({ phase: "cancelled", executionState: "stopped" }))).toBe("Отменена");
    expect(statusLabel(task({ executionState: "finished" }))).toBe("Работа");
  });
});

describe("statusLabel — robustness", () => {
  it("does not touch the machine values", () => {
    const input = task({ phase: "review" });
    statusLabel(input);
    expect(input).toEqual({ ...base, phase: "review" });
  });
  it("never throws on a permitted value of any dictionary (R-01)", () => {
    const phases = ["inbox", "analysis", "ready", "work", "review", "accepted", "archived", "cancelled"] as const;
    const avails = ["runnable", "blocked", "waiting_decision", "needs_context", "paused", "unknown"] as const;
    const execs = [
      "none", "queued", "dispatching", "running", "awaiting_input", "stop_requested", "stopped",
      "finished", "failed_agent", "failed_infra", "lost", "unknown", "superseded",
    ] as const;
    let n = 0;
    for (const phase of phases) for (const availability of avails) for (const executionState of execs) {
      expect(statusLabel(task({ phase, availability, executionState })).length).toBeGreaterThan(0);
      n++;
    }
    expect(n).toBe(8 * 6 * 13);
  });
  it("never throws on any of the 24 block reasons", () => {
    const reasons = [
      "dependency_open", "decision_pending", "context_missing", "no_executor", "node_unreachable",
      "node_incompatible", "node_draining", "model_unavailable", "skill_missing", "mcp_tool_missing",
      "auth_expired", "budget_exceeded", "paused_by_owner", "paused_unverified", "unknown_attempt_state",
      "acceptance_pending", "controller_unavailable", "policy_denied", "config_violation",
      "enforcement_unavailable", "node_quarantined", "approval_required", "write_scope_conflict", "safe_mode",
    ] as const;
    expect(reasons.length).toBe(24);
    for (const blockReason of reasons) expect(statusLabel(task({ availability: "blocked", blockReason })).length).toBeGreaterThan(0);
  });
  it("rejects an unknown phase, availability, execution state and block reason, naming the value (M17)", () => {
    expect(() => statusLabel(task({ phase: "bogus" as never }))).toThrow(/bogus/);
    expect(() => statusLabel(task({ availability: "weird" as never }))).toThrow(/weird/);
    expect(() => statusLabel(task({ executionState: "odd" as never }))).toThrow(/odd/);
    expect(() => statusLabel(task({ availability: "blocked", blockReason: "no_such_reason" as never }))).toThrow(/no_such_reason/);
  });
});
