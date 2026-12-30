import { describe, expect, it, vi } from "vitest";
import { clearPlan, escalationPlan, reconcileStartAction, nextDue } from "./reconcile-policy.ts";
import { startReconcileDriver } from "./reconcile-driver.ts";

describe("правила сверки", () => {
  it("собственная причина снимается только последней", () => {
    expect(clearPlan({ spawn: true, sends: ["a"] }, { kind: "send", outboxId: "a" })).toEqual({ restore: false });
    expect(clearPlan({ spawn: false, sends: [] }, { kind: "send", outboxId: "absent" })).toEqual({ restore: false });
    expect(clearPlan({ spawn: true, sends: ["a"] }, { kind: "spawn" })).toEqual({ restore: false });
    expect(clearPlan({ spawn: false, sends: ["a"] }, { kind: "send", outboxId: "a" })).toEqual({ restore: true });
  });
  it("эскалация соблюдает паузу и состояние записи", () => {
    const facts = { task: { availability: "paused", block_reason: "paused_by_owner" }, dispatch: { state: "unknown" }, sourceKind: "send" as const, outboxId: "a" };
    expect(escalationPlan(facts)).toMatchObject({ escalate: true, task: "keep", attempt: "unknown", question: { key: "send.reconciliation_required:a" } });
    expect(escalationPlan({ ...facts, dispatch: { state: "bound" }, sourceKind: "spawn" })).toMatchObject({ escalate: false });
  });
  it("закрывает найденный запуск, распределяет сроки", () => {
    expect(reconcileStartAction({ dispatch: { state: "bound" }, intent: { kind: "spawn", state: "unknown" } })).toBe("close_intent_done");
    expect(nextDue({ settleAt: 30000, now: 29999, guardEveryMs: 60000, lastGuardAt: 0, sendUnknown: ["a", "b"] })).toEqual({ reconcileAt: 30000, runGuard: false, reconcileSend: ["a", "b"] });
  });
});

it("драйвер соблюдает сроки, повторяет после исключения и останавливается", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  try {
    const reconcile = vi.fn().mockRejectedValueOnce(new Error("сбой")).mockResolvedValue(undefined);
    const guardDuplicates = vi.fn();
    const reconcileSend = vi.fn();
    const log = vi.fn();
    const driver = startReconcileDriver({
      clock: { now: Date.now, schedule: (delay, fn) => { const timer = setTimeout(fn, delay); return () => clearTimeout(timer); } },
      readDue: () => ({ unknown: [{ dispatchId: "d", settleAt: 30000 }], bound: ["bound"], sendUnknown: ["a", "b"] }),
      reconcile, reconcileSend, guardDuplicates, recheckBoundModel: vi.fn(), log,
    });
    await vi.advanceTimersByTimeAsync(29999);
    expect(reconcile).toHaveBeenCalledTimes(0);
    expect(guardDuplicates.mock.calls).toEqual([["bound"]]);
    expect(reconcileSend.mock.calls).toEqual([["a"], ["b"]]);
    await vi.advanceTimersByTimeAsync(1);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("dispatch.reconcile_failed", "d", expect.any(Error));
    await vi.advanceTimersByTimeAsync(30000);
    expect(guardDuplicates).toHaveBeenCalledTimes(2);
    expect(reconcile).toHaveBeenCalledTimes(2);
    driver.stop();
    await vi.advanceTimersByTimeAsync(120000);
    expect(reconcile).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

it("драйвер учитывает новое окно, открытое самой сверкой", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  try {
    let settleAt: number | undefined;
    const reconcile = vi.fn(() => {
      settleAt = 30000;
      return { ok: true as const, value: { result: "waiting", settleAt } };
    });
    const driver = startReconcileDriver({
      clock: { now: Date.now, schedule: (delay, fn) => { const timer = setTimeout(fn, delay); return () => clearTimeout(timer); } },
      readDue: () => ({ unknown: [{ dispatchId: "d", settleAt }], bound: [], sendUnknown: [] }),
      reconcile, reconcileSend: vi.fn(), guardDuplicates: vi.fn(), recheckBoundModel: vi.fn(), log: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(29999);
    expect(reconcile).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reconcile).toHaveBeenCalledTimes(2);
    driver.stop();
  } finally { vi.useRealTimers(); }
});

it("bindingWinner различает первый ответ, повтор, совпадение и отсутствие ответа", async () => {
  const { bindingWinner } = await import("./reconcile-policy.ts");
  const x = { nodeId: "n1", threadId: "X" }, y = { nodeId: "n1", threadId: "Y" };
  expect(bindingWinner({ fromEvent: { threadRef: x }, fromResponse: { threadRef: y, isRepeat: true } })).toEqual({ bindTo: y, escalate: x });
  expect(bindingWinner({ fromEvent: { threadRef: x }, fromResponse: { threadRef: y, isRepeat: false } })).toEqual({ bindTo: x, escalate: y });
  expect(bindingWinner({ fromEvent: { threadRef: x }, fromResponse: { threadRef: { ...x }, isRepeat: true } })).toEqual({ bindTo: x, escalate: null });
  expect(bindingWinner({ fromEvent: { threadRef: x }, fromResponse: { threadRef: { ...x }, isRepeat: false } })).toEqual({ bindTo: x, escalate: null });
  const remote = { ...x, nodeId: "remote" };
  expect(bindingWinner({ fromEvent: { threadRef: x }, fromResponse: { threadRef: remote, isRepeat: true } })).toEqual({ bindTo: remote, escalate: x });
  expect(bindingWinner({ fromEvent: { threadRef: x }, fromResponse: null })).toEqual({ bindTo: x, escalate: null });
});

it("драйвер передаёт срок каждой сверки в nextDue", async () => {
  const policy = await import("./reconcile-policy.ts");
  const due = vi.spyOn(policy, "nextDue");
  const driver = startReconcileDriver({
    clock: { now: () => 1, schedule: () => () => { } },
    readDue: () => ({ unknown: [{ dispatchId: "d", settleAt: 30000 }], bound: [], sendUnknown: [] }),
    reconcile: vi.fn(), reconcileSend: vi.fn(), guardDuplicates: vi.fn(), recheckBoundModel: vi.fn(), log: vi.fn(),
  });
  try { expect(due).toHaveBeenCalledWith(expect.objectContaining({ settleAt: 30000 })); }
  finally { driver.stop(); due.mockRestore(); }
});

it("poke: сверка сейчас; просьба во время прохода выполняется сразу после него", async () => {
  const delays: number[] = [];
  let release: (() => void) | undefined;
  let calls = 0;
  const driver = startReconcileDriver({
    clock: { now: () => 1, schedule: (delay) => { delays.push(delay); return () => { }; } },
    readDue: () => ({ unknown: [], bound: [], sendUnknown: ["o1"] }),
    reconcile: vi.fn(), reconcileSend: () => (++calls === 2 ? new Promise<void>((done) => { release = done; }) : undefined),
    guardDuplicates: vi.fn(), recheckBoundModel: vi.fn(), log: vi.fn(),
  });
  await vi.waitFor(() => expect(delays).toEqual([60_000]));
  driver.poke();
  await vi.waitFor(() => expect(calls).toBe(2));
  driver.poke();
  expect(calls).toBe(2);
  release!();
  await vi.waitFor(() => expect(delays).toEqual([60_000, 0]));
  driver.stop();
  driver.poke();
  expect(calls).toBe(2);
});
