// P3B-04 (возврат T576): чистые правила — состояние × действие → разрешено / отказ; приоритет причин блокировки. Литералы — из
// data-schema §0a.1/§0a.3/§0a.7 и ADR-0011 §2; без времени и хранилища (перенос в Rust-ядро, PR-05).
import { describe, expect, it } from "vitest";
import { TASK_PHASES } from "../../domain/index.ts";
import { acceptRule, liveBlocks, pauseRule, restoreBlock, transitionRule, type TransitionFacts } from "./rules.ts";

const facts = (from: string, to: string, over: Partial<TransitionFacts> = {}): TransitionFacts =>
  ({ from, to, changeApplied: false, previousAttempt: null, ...over }) as TransitionFacts;

describe("transitionRule", () => {
  it("обычный старт и пересмотр до старта не требуют change_request (§0a.1, №5 — только work/review→analysis)", () => {
    expect(transitionRule(facts("inbox", "analysis"))).toEqual({ ok: true, newAttempt: false });
    expect(transitionRule(facts("ready", "analysis"))).toEqual({ ok: true, newAttempt: false });
    expect(transitionRule(facts("analysis", "ready"))).toMatchObject({ ok: true });
  });
  it("work→analysis и review→analysis — только после применённого change_request", () => {
    for (const from of ["work", "review"]) {
      expect(transitionRule(facts(from, "analysis"))).toEqual({ ok: false, code: "change_request_required", params: { to: "analysis" } });
      expect(transitionRule(facts(from, "analysis", { changeApplied: true }))).toMatchObject({ ok: true });
    }
  });
  it("(P7-06b) переходом в accepted не ходят ни из какой фазы — только task.accept из review; review→work — новая попытка", () => {
    for (const from of ["review", "work", "accepted"]) {
      expect(transitionRule(facts(from, "accepted"))).toEqual({ ok: false, code: "transition_not_available", params: { from, to: "accepted" } });
    }
    expect(acceptRule("review")).toEqual({ ok: true, newAttempt: false });
    expect(acceptRule("work")).toEqual({ ok: false, code: "transition_denied", params: { from: "work", to: "accepted" } });
    expect(transitionRule(facts("review", "work", { previousAttempt: { state: "finished" } }))).toEqual({ ok: true, newAttempt: true });
    expect(transitionRule(facts("review", "work", { previousAttempt: { state: "stopped" } }))).toMatchObject({ ok: true, newAttempt: true });
    expect(transitionRule(facts("review", "work"))).toEqual({ ok: true, newAttempt: true });
  });
  it("review→work при незавершённой или неподтверждённо остановленной попытке — отказ", () => {
    for (const state of ["running", "queued", "lost", "unknown", "failed_infra", "stop_requested", "superseded"]) {
      expect(transitionRule(facts("review", "work", { previousAttempt: { state } })), state).toEqual({ ok: false, code: "attempt_still_open", params: { state } });
    }
  });
  it("cancelled, archived и work→ready — не через transition; прочее вне таблицы — transition_denied", () => {
    for (const to of ["cancelled", "archived"]) for (const from of TASK_PHASES) expect(transitionRule(facts(from, to)), `${from}→${to}`).toMatchObject({ ok: false, code: "transition_not_available" });
    expect(transitionRule(facts("work", "ready"))).toMatchObject({ ok: false, code: "transition_not_available" });
    expect(transitionRule(facts("ready", "review"))).toEqual({ ok: false, code: "transition_denied", params: { from: "ready", to: "review" } });
    expect(transitionRule(facts("accepted", "work"))).toMatchObject({ ok: false, code: "transition_denied" });
    expect(transitionRule(facts("work", "work"))).toMatchObject({ ok: false, code: "transition_denied" });
  });
});

describe("pauseRule", () => {
  const free = { availability: "runnable", block_reason: null } as const;
  it("пауза поверх свободной или блокированной — применяется", () => {
    expect(pauseRule(free, "unverified")).toBe("apply");
    expect(pauseRule({ availability: "blocked", block_reason: "dependency_open" }, "owner_signed")).toBe("apply");
  });
  it("повтор и понижение — без изменений; подпись неподписанной паузы — upgrade", () => {
    const owner = { availability: "paused", block_reason: "paused_by_owner" } as const;
    const loose = { availability: "paused", block_reason: "paused_unverified" } as const;
    expect(pauseRule(owner, "owner_signed")).toBe("unchanged");
    expect(pauseRule(owner, "unverified")).toBe("unchanged");
    expect(pauseRule(loose, "unverified")).toBe("unchanged");
    expect(pauseRule(loose, "owner_signed")).toBe("upgrade");
  });
});

describe("restoreBlock: приоритет причин (P3D-02b, §0a.3 п.2)", () => {
  const b = (availability: string, block_reason: string | null) => ({ availability, block_reason }) as never;
  it("unknown_* выше группы waiting_decision; внутри неё approval_required › decision_pending › acceptance_pending", () => {
    expect(restoreBlock([b("waiting_decision", "approval_required"), b("unknown", "unknown_attempt_state")])).toEqual(b("unknown", "unknown_attempt_state"));
    expect(restoreBlock([b("unknown", "safe_mode"), b("waiting_decision", "approval_required")])).toEqual(b("unknown", "safe_mode"));
    expect(restoreBlock([b("waiting_decision", "acceptance_pending"), b("waiting_decision", "decision_pending"), b("waiting_decision", "approval_required")])).toEqual(b("waiting_decision", "approval_required"));
    expect(restoreBlock([b("waiting_decision", "acceptance_pending"), b("waiting_decision", "decision_pending")])).toEqual(b("waiting_decision", "decision_pending"));
  });
  it("waiting_decision выше blocked, blocked выше needs_context; свободное состояние младше любой блокировки", () => {
    expect(restoreBlock([b("blocked", "dependency_open"), b("waiting_decision", "acceptance_pending")])).toEqual(b("waiting_decision", "acceptance_pending"));
    expect(restoreBlock([b("needs_context", "context_missing"), b("blocked", "write_scope_conflict")])).toEqual(b("blocked", "write_scope_conflict"));
    expect(restoreBlock([b("runnable", null), b("needs_context", "context_missing")])).toEqual(b("needs_context", "context_missing"));
  });
  it("одно свободное состояние — runnable; пустой список фактов — undefined (молчаливого runnable нет)", () => {
    expect(restoreBlock([b("runnable", null)])).toEqual({ availability: "runnable", block_reason: null });
    expect(restoreBlock([])).toBeUndefined();
  });
});

describe("liveBlocks: причины после паузы пересчитываются по текущим фактам", () => {
  const dep = { availability: "blocked", block_reason: "dependency_open" } as never;
  const appr = { availability: "waiting_decision", block_reason: "approval_required" } as never;
  const unk = { availability: "unknown", block_reason: "unknown_attempt_state" } as never;
  const free = { availability: "runnable", block_reason: null } as never;
  const facts = (saved: unknown[], attemptState: string | null, dependencyOpen: boolean) => ({ saved, attemptState, dependencyOpen }) as never;
  it("пересчитываемые причины берутся из фактов, остальные переносятся", () => {
    expect(liveBlocks(facts([dep], null, false))).toEqual([free]);
    expect(liveBlocks(facts([unk], "finished", false))).toEqual([free]);
    expect(liveBlocks(facts([appr], "unknown", false))).toEqual([appr, unk]);
    expect(liveBlocks(facts([free], null, true))).toEqual([free, dep]);
    expect(liveBlocks(facts([dep, appr], null, true))).toEqual([appr, dep]);
  });
  it("результат вместе с restoreBlock даёт старшую по P3D-02b", () => {
    expect(restoreBlock(liveBlocks(facts([appr], "unknown", true)))).toEqual(unk);
    expect(restoreBlock(liveBlocks(facts([unk], "running", true)))).toEqual(dep);
  });
});
