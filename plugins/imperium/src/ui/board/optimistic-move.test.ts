// P4-05: наложение одной команды карточки — шесть строк таблицы исходов и следующий снимок.
import { describe, expect, it } from "vitest";
import type { Result, ResultError } from "../../core/application/result.ts";
import type { BoardTask, ConnectionInfo } from "../ports.ts";
import { answerMove, held, loseMove, seeSnapshot, shownRow, startMove, type Move } from "./optimistic-move.ts";

function row(rev: number, phase: BoardTask["phase"]): BoardTask {
  return {
    taskId: "t", rev, title: "Разбор", priority: 0, project: { id: "p", name: "web" }, campaign: { id: "c", title: "Запуск" },
    phase, stageName: null, availability: "runnable", blockReason: null, assignee: null, attempt: null,
    reviewComplete: false, evidenceComplete: false, lastEvent: null, requirementCodes: [],
  };
}

const toAnalysis = (task: BoardTask | null): BoardTask | null => (task === null ? null : { ...task, phase: "analysis" });
const LIVE: ConnectionInfo = { state: "live", lastConfirmedAt: null };

const sent = (link: ConnectionInfo | null = LIVE): Move => startMove({ rev: 4, value: row(4, "ready") }, toAnalysis, link)!;
const phaseOf = (move: Move, current = row(4, "ready")) => shownRow(move, current).phase;

const ok = (newRev: number): Result => ({ status: "ok", entity_refs: [], new_rev: newRev, event_id: "e1" });
const refusal = (code: string): ResultError => ({ code, i18n_key: `error.${code}`, params: {}, retryable: false });
const failedWith = (status: "rejected" | "conflict" | "unknown", code: string): Result =>
  ({ status, entity_refs: [], event_id: null, error: refusal(code) });

describe("(9) шесть строк таблицы исходов", () => {
  it("отправлено: наложение держится, ответа нет", () => {
    const move = sent();
    expect([move.verdict, held(move), phaseOf(move)]).toEqual(["sending", true, "analysis"]);
  });
  it("1: обещание отклонено — не подтверждено, наложение остаётся", () => {
    const move = loseMove(sent());
    expect([move.verdict, held(move), phaseOf(move)]).toEqual(["unconfirmed", true, "analysis"]);
  });
  it("2: ok — подтверждено; снимок с этой ревизией снимает наложение", () => {
    const move = answerMove(sent(), ok(5));
    expect([move.verdict, held(move), phaseOf(move)]).toEqual(["done", true, "analysis"]);
    const after = seeSnapshot(move, row(5, "analysis"), false);
    expect([after.verdict, held(after)]).toEqual(["done", false]);
  });
  it("2: ok — снимок со старой ревизией наложение не снимает", () => {
    expect(held(seeSnapshot(answerMove(sent(), ok(5)), row(4, "ready"), false))).toBe(true);
  });
  it("3: accepted_pending — ожидает принятия до снимка с новой ревизией", () => {
    const move = answerMove(sent(), { status: "accepted_pending", entity_refs: [], event_id: "e1" });
    expect([move.verdict, held(move), phaseOf(move)]).toEqual(["pending", true, "analysis"]);
    expect(held(seeSnapshot(move, row(4, "ready"), false))).toBe(true);
    const after = seeSnapshot(move, row(5, "analysis"), false);
    expect([after.verdict, held(after)]).toEqual(["pending", false]);
  });
  it("3: accepted_pending с new_rev — наложение держится, пока ревизия строки меньше названной", () => {
    const move = answerMove(sent(), { status: "accepted_pending", entity_refs: [], new_rev: 6, event_id: "e1" });
    expect(held(seeSnapshot(move, row(5, "ready"), false))).toBe(true);
    expect(held(seeSnapshot(move, row(6, "analysis"), false))).toBe(false);
  });
  it("4: rejected — наложение снято, ошибка сохранена", () => {
    const move = answerMove(sent(), failedWith("rejected", "transition_denied"));
    expect([move.verdict, held(move), phaseOf(move), move.error?.code]).toEqual(["refused", false, "ready", "transition_denied"]);
  });
  it("5: conflict — наложение снято", () => {
    const move = answerMove(sent(), failedWith("conflict", "rev_conflict"));
    expect([move.verdict, held(move), phaseOf(move), move.error?.code]).toEqual(["conflict", false, "ready", "rev_conflict"]);
  });
  it("6: unknown — как строка 1", () => {
    const move = answerMove(sent(), failedWith("unknown", "operation_failed"));
    expect([move.verdict, held(move), phaseOf(move)]).toEqual(["unconfirmed", true, "analysis"]);
  });
  it.each([
    ["без entity_refs", { status: "ok", new_rev: 5, event_id: "e1" }],
    ["чужой статус", { status: "done", entity_refs: [], event_id: "e1" }],
    ["отказ без ошибки", { status: "rejected", entity_refs: [], event_id: null }],
    ["пусто", undefined],
  ])("ответ не по контракту (%s) — не подтверждено, не успех", (_name, reply) => {
    const move = answerMove(sent(), reply);
    expect([move.verdict, held(move)]).toEqual(["unconfirmed", true]);
  });
});

describe("(8) снимок после обрыва", () => {
  it("не подтверждено: следующий снимок решает; поздний ok ничего не меняет", () => {
    const after = seeSnapshot(loseMove(sent()), row(5, "ready"), true);
    expect([after.verdict, held(after), shownRow(after, row(5, "ready")).phase]).toEqual(["unconfirmed", false, "ready"]);
    expect(answerMove(after, ok(5))).toBe(after);
  });
  it("в пути, переподключение и новая ревизия: не подтверждено, поздний ok ничего не меняет", () => {
    const after = seeSnapshot(sent(), row(5, "ready"), true);
    expect([after.verdict, held(after)]).toEqual(["unconfirmed", false]);
    expect(answerMove(after, ok(5))).toBe(after);
  });
  it("в пути без переподключения снимок наложения не снимает", () => {
    const after = seeSnapshot(sent(), row(5, "ready"), false);
    expect([after.verdict, held(after), shownRow(after, row(5, "ready")).phase]).toEqual(["sending", true, "analysis"]);
  });
  it("задачи в снимке нет: команда остаётся как есть", () => {
    const move = sent();
    expect(seeSnapshot(move, undefined, true)).toBe(move);
  });
});

describe("создание: строки задачи нет", () => {
  const create = (): Move => startMove({ rev: 0, value: null }, (task) => task, LIVE)!;
  it("в пути — снимок ничего не решает", () => {
    expect(held(seeSnapshot(create(), null, true))).toBe(true);
  });
  it.each([
    ["ok", () => answerMove(create(), ok(1))],
    ["не подтверждено", () => loseMove(create())],
  ])("%s: следующий снимок завершает команду", (_name, made) => {
    expect(held(seeSnapshot(made(), null, false))).toBe(false);
  });
});

describe("связь (D872)", () => {
  it("потеряна — писать нельзя", () => {
    expect(startMove({ rev: 4, value: row(4, "ready") }, toAnalysis, { state: "lost", lastConfirmedAt: null })).toBeNull();
  });
  it.each([["нет сведений", null], ["устарела", { state: "stale", lastConfirmedAt: null } as const]])("%s — писать можно", (_name, link) => {
    expect(held(sent(link))).toBe(true);
  });
});
