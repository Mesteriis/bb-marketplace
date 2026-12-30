// T1552: одна кнопка «Отменить» — остановка, подтверждение BB, затем отмена.
import { describe, expect, it } from "vitest";
import type { Result } from "../../core/application/result.ts";
import { cancelTask, type CancelDraft } from "./cancel-flow.ts";

interface Attempt {
  readonly executionState: string;
  readonly stopProven?: boolean;
  readonly withdrawn?: boolean;
}

const details = (rev: number, attempt: Attempt | null) => ({
  task: { id: "t1", title: "Разбор", phase: "work", rev, projectId: "p1", campaignId: "c1" },
  criteria: [], totals: { criteria: { mandatory: 0 } }, criteriaState: null, currentCheck: null, reviewComplete: false,
  assignment: null, checkRun: null, reports: [],
  currentAttempt: attempt === null ? null : { attemptId: "a1", ...attempt },
});

const ok: Result = { status: "ok", entity_refs: [], event_id: "e1" };
const no: Result = { status: "rejected", entity_refs: [], event_id: null, error: { code: "nothing_to_stop", i18n_key: "error.nothing_to_stop", params: {}, retryable: false } };

/** Чтения идут по списку, последнее повторяется. */
function world(reads: readonly (readonly [number, Attempt | null])[], replies: readonly Result[] = []) {
  const sent: CancelDraft[] = [];
  let at = 0;
  let waits = 0;
  return {
    sent, waits: () => waits,
    deps: {
      read: async () => details(...reads[Math.min(at++, reads.length - 1)]!),
      send: async (draft: CancelDraft) => ({ kind: "answer" as const, result: replies[sent.push(draft) - 1] ?? ok }),
      wait: async () => void (waits += 1),
    },
  };
}

const CANCEL = (rev: number): CancelDraft => ({ name: "task.cancel", scope: { task: "t1" }, expectedRev: rev, payload: {} });
const STOP = (rev: number): CancelDraft => ({ name: "request_stop", scope: { task: "t1" }, expectedRev: rev, payload: { attempt_id: "a1" } });

describe("отмена задачи", () => {
  it.each([
    ["попытки нет", null],
    ["попытка закончена", { executionState: "finished" }],
    ["остановка уже подтверждена", { executionState: "stopped", stopProven: true }],
    ["пуск снят до отправки", { executionState: "stopped", withdrawn: true }],
  ] as const)("%s — сразу отмена, без остановки", async (_name, attempt) => {
    const w = world([[4, attempt]]);
    expect(await cancelTask(w.deps)).toEqual({ kind: "cancelled" });
    expect(w.sent).toEqual([CANCEL(4)]);
  });

  it("идущая попытка: остановка, ожидание подтверждения, отмена по новой ревизии", async () => {
    const w = world([[4, { executionState: "running" }], [5, { executionState: "stop_requested" }], [6, { executionState: "stopped", stopProven: true }]]);
    expect(await cancelTask(w.deps)).toEqual({ kind: "cancelled" });
    expect(w.sent).toEqual([STOP(4), CANCEL(6)]);
    expect(w.waits()).toBe(2);
  });

  it.each([
    ["остановка так и не подтверждена", { executionState: "stop_requested" }],
    ["«остановлена» без доказательства хоста", { executionState: "stopped" }],
  ] as const)("%s — задача не отменяется и об этом сказано", async (_name, last) => {
    const w = world([[4, { executionState: "running" }], [5, last]]);
    expect(await cancelTask(w.deps)).toEqual({ kind: "notStopped" });
    expect(w.sent).toEqual([STOP(4)]);
    expect(w.waits()).toBeGreaterThan(5);
  });

  it("остановку уже просили — вторая не уходит", async () => {
    const w = world([[4, { executionState: "stop_requested" }], [5, { executionState: "stopped", stopProven: true }]]);
    expect(await cancelTask(w.deps)).toEqual({ kind: "cancelled" });
    expect(w.sent).toEqual([CANCEL(5)]);
  });

  /** Задача, чью остановку BB подтверждает на заданной миллисекунде; часы идут только паузами отмены. */
  function late(confirmedAt: number) {
    const sent: CancelDraft[] = [];
    let clock = 0;
    let stoppings = 0;
    return {
      sent, clock: () => clock, stoppings: () => stoppings,
      deps: {
        read: async () => details(4, clock >= confirmedAt ? { executionState: "stopped", stopProven: true } : { executionState: "stop_requested" }),
        send: async (draft: CancelDraft) => (sent.push(draft), { kind: "answer" as const, result: ok }),
        wait: async (ms: number) => void (clock += ms),
        stopping: () => void (stoppings += 1),
      },
    };
  }

  it.each([5_000, 40_000, 90_000])("подтверждение на %i мс: отмена доводится сама", async (confirmedAt) => {
    const w = late(confirmedAt);
    expect(await cancelTask(w.deps)).toEqual({ kind: "cancelled" });
    expect(w.sent).toEqual([CANCEL(4)]);
    expect(w.clock()).toBe(confirmedAt);
    expect(w.stoppings()).toBe(1);
  });

  it("дольше двух минут не ждём: задача не отменяется", async () => {
    const w = late(125_000);
    expect(await cancelTask(w.deps)).toEqual({ kind: "notStopped" });
    expect(w.clock()).toBe(120_000);
    expect(w.sent).toEqual([]);
  });

  it("у задачи без исполнителя про остановку не говорят", async () => {
    let stoppings = 0;
    const w = world([[4, null]]);
    expect(await cancelTask({ ...w.deps, stopping: () => void (stoppings += 1) })).toEqual({ kind: "cancelled" });
    expect(stoppings).toBe(0);
  });

  it("отказ остановки отдаётся как есть, отмена не уходит", async () => {
    const w = world([[4, { executionState: "running" }]], [no]);
    expect(await cancelTask(w.deps)).toEqual({ kind: "refused", error: no.error });
    expect(w.sent).toEqual([STOP(4)]);
  });

  it("отказ самой отмены и неотправленная команда называются", async () => {
    const refused = world([[4, null]], [no]);
    expect(await cancelTask(refused.deps)).toEqual({ kind: "refused", error: no.error });
    const locked = world([[4, null]]);
    expect(await cancelTask({ ...locked.deps, send: async () => ({ kind: "not_sent" as const, reason: "changed" as const }) })).toEqual({ kind: "notSent", reason: "changed" });
  });

  it("задача не прочитана — ничего не отправлено", async () => {
    const w = world([[4, null]]);
    expect(await cancelTask({ ...w.deps, read: async () => ({}) })).toEqual({ kind: "unconfirmed" });
    expect(w.sent).toEqual([]);
  });
});
