import { describe, expect, it } from "vitest";
import type { ConnectionInfo } from "../ports.ts";
import { applySnapshot, beginEdit, createOptimistic, dismissRollback, settleEdit, visibleOf, type OptimisticState } from "./optimistic.ts";

const LIVE: ConnectionInfo = { state: "live", lastConfirmedAt: null };
const BASE = { rev: 3, value: ["inbox"] };
const add = (name: string) => (v: string[]) => [...v, name];
const started = (): OptimisticState<string[]> => beginEdit(createOptimistic(BASE), { id: "c1", apply: add("moved") }, LIVE)!;
const error = (code: string, key: string) => ({ code, i18n_key: key, params: {}, retryable: false });
const CONFLICT = { key: "error.rev_conflict", params: { expected: 3, actual: 4 } };

describe("оптимистичные изменения", () => {
  it("правка показана сразу и помечена, подтверждённое значение не тронуто", () => {
    const s = started();
    expect(visibleOf(s)).toEqual({ value: ["inbox", "moved"], pending: ["c1"] });
    expect(s.confirmed).toEqual(BASE);
    expect(s.rollbacks).toEqual([]);
  });
  it("без связи (не подключено, lost) запись не начинается; при stale — начинается", () => {
    const base = createOptimistic(BASE);
    expect(beginEdit(base, { id: "c1", apply: add("x") }, null)).toBeNull();
    expect(beginEdit(base, { id: "c1", apply: add("x") }, { state: "lost", lastConfirmedAt: null })).toBeNull();
    expect(beginEdit(base, { id: "c1", apply: add("x") }, { state: "stale", lastConfirmedAt: null })).not.toBeNull();
  });
  it.each(["rejected", "conflict"] as const)("%s → откат с причиной из ответа", (status) => {
    const s = settleEdit(started(), "c1", { status, error: error("denied", "error.permission_denied") });
    expect(visibleOf(s)).toEqual({ value: ["inbox"], pending: [] });
    expect(s.rollbacks).toEqual([{ id: "c1", reason: { key: "error.permission_denied", params: {} } }]);
  });
  it("ok → пометка держится до снимка с новой ревизией, значение не мигает назад", () => {
    const ok = settleEdit(started(), "c1", { status: "ok", new_rev: 4 });
    expect(visibleOf(ok)).toEqual({ value: ["inbox", "moved"], pending: ["c1"] });
    const older = applySnapshot(ok, BASE, { reconnected: false });
    expect(visibleOf(older).pending).toEqual(["c1"]);
    const fresh = applySnapshot(older, { rev: 4, value: ["inbox", "moved"] }, { reconnected: false });
    expect(visibleOf(fresh)).toEqual({ value: ["inbox", "moved"], pending: [] });
    expect(fresh.rollbacks).toEqual([]);
  });
  it("ok после того, как снимок с этой ревизией уже пришёл, — пометка снимается сразу", () => {
    const ahead = applySnapshot(started(), { rev: 4, value: ["inbox", "moved"] }, { reconnected: false });
    expect(visibleOf(settleEdit(ahead, "c1", { status: "ok", new_rev: 4 })).pending).toEqual([]);
  });
  it("ok без new_rev — пометка до следующего снимка", () => {
    const ok = settleEdit(started(), "c1", { status: "ok" });
    expect(visibleOf(applySnapshot(ok, BASE, { reconnected: false }))).toEqual({ value: ["inbox"], pending: [] });
  });
  it("accepted_pending не выдаётся за готовое: пометка остаётся после снимков и переподключения", () => {
    const pending = settleEdit(started(), "c1", { status: "accepted_pending", new_rev: 4 });
    const after = applySnapshot(pending, { rev: 4, value: ["inbox"] }, { reconnected: true });
    expect(visibleOf(after).pending).toEqual(["c1"]);
    expect(after.rollbacks).toEqual([]);
    expect(visibleOf(settleEdit(after, "c1", { status: "ok", new_rev: 4 })).pending).toEqual([]);
  });
  it("unknown: пометка до сверки; сервер не изменился → откат с причиной ответа", () => {
    const unknown = settleEdit(started(), "c1", { status: "unknown", error: error("transaction_aborted", "error.transaction_aborted") });
    expect(visibleOf(unknown).pending).toEqual(["c1"]);
    const after = applySnapshot(unknown, BASE, { reconnected: false });
    expect(visibleOf(after).pending).toEqual([]);
    expect(after.rollbacks).toEqual([{ id: "c1", reason: { key: "error.transaction_aborted", params: {} } }]);
  });
  it("unknown: ревизию подняло чужое изменение → правка откатывается с причиной, а не исчезает молча", () => {
    const unknown = settleEdit(started(), "c1", { status: "unknown", error: error("transaction_aborted", "error.transaction_aborted") });
    const after = applySnapshot(unknown, { rev: 4, value: ["чужая"] }, { reconnected: false });
    expect(visibleOf(after)).toEqual({ value: ["чужая"], pending: [] });
    expect(after.rollbacks).toEqual([{ id: "c1", reason: { key: "error.transaction_aborted", params: {} } }]);
  });
  it("после переподключения неотвеченная правка с устаревшей rev откатывается с причиной", () => {
    const s = applySnapshot(started(), { rev: 4, value: ["work"] }, { reconnected: true });
    expect(visibleOf(s)).toEqual({ value: ["work"], pending: [] });
    expect(s.rollbacks).toEqual([{ id: "c1", reason: CONFLICT }]);
  });
  it("переподключение с той же ревизией не откатывает", () => {
    const s = applySnapshot(started(), BASE, { reconnected: true });
    expect(visibleOf(s).pending).toEqual(["c1"]);
    expect(s.rollbacks).toEqual([]);
  });
  it("обычный снимок с новой ревизией не откатывает ещё отправляющуюся правку: ответ впереди", () => {
    const s = applySnapshot(started(), { rev: 4, value: ["work"] }, { reconnected: false });
    expect(visibleOf(s)).toEqual({ value: ["work", "moved"], pending: ["c1"] });
  });
  it("поздний ok снимает ошибочное сообщение об откате (ответ был потерян, но запись прошла)", () => {
    const rolled = applySnapshot(started(), { rev: 4, value: ["inbox", "moved"] }, { reconnected: true });
    expect(settleEdit(rolled, "c1", { status: "ok", new_rev: 4 }).rollbacks).toEqual([]);
  });
  it("тот же снимок без правок не меняет объект состояния", () => {
    const s = createOptimistic(BASE);
    expect(applySnapshot(s, { rev: 3, value: ["inbox"] }, { reconnected: false })).toBe(s);
  });
  it("сообщение об откате можно закрыть; хранится не больше 20", () => {
    let s = createOptimistic(BASE);
    for (let i = 0; i < 25; i += 1) {
      s = settleEdit(beginEdit(s, { id: `c${i}`, apply: add("x") }, LIVE)!, `c${i}`, { status: "rejected", error: error("d", "error.permission_denied") });
    }
    expect(s.rollbacks.map((r) => r.id)).toEqual(Array.from({ length: 20 }, (_, i) => `c${i + 5}`));
    expect(dismissRollback(s, "c5").rollbacks).toHaveLength(19);
  });
});
