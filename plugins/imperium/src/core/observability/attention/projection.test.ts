// P6B-07 (7), (8): проекция строится из событий; порядок и повторы поступления на неё не влияют.
import { describe, expect, it } from "vitest";
import { applyAttentionEvent, attentionQueue, emptyAttention, type AttentionEvent } from "./projection.ts";

type Raw = Record<string, unknown>;
const row = (id: string, over: Raw = {}): Raw => ({
  id, campaign_id: "c1", addressee: "owner", text: "т", options_json: "{}", recommendation: null, blocks_json: "[]",
  status: "open", expires_policy: null, rev: 1, created_at: 10, updated_at: 10, created_by: "owner", ...over,
});
const event = (seq: number, action: string, payload: unknown, over: Partial<AttentionEvent> = {}): AttentionEvent => ({
  seq, origin_node_id: "n1", action, payload_json: typeof payload === "string" ? payload : JSON.stringify(payload), created_at: seq * 100, ...over,
});
const changed = (seq: number, id: string, over: Raw = {}) => event(seq, "question.changed", row(id, over));
const opened = (seq: number, over: Raw = {}, origin = "n1") =>
  event(seq, "reconcile.opened", {
    intent_id: "i1", kind: "send", attempt_id: null, dispatch_id: null, dispatch_rev: null, question_id: null,
    scope: { project_id: "p1" }, candidates: [], ...over,
  }, { origin_node_id: origin });
const resolved = (seq: number, opened_seq: number, origin = "n1") => event(seq, "reconcile.resolve", { opened_seq, decision: "cancel" }, { origin_node_id: origin });

const queue = (events: readonly AttentionEvent[]) => {
  const state = emptyAttention();
  for (const e of events) applyAttentionEvent(state, e);
  return attentionQueue(state);
};
const items = (events: readonly AttentionEvent[]) => {
  const r = queue(events);
  if (!r.ok) throw new Error(r.code);
  return r.items;
};
const ids = (events: readonly AttentionEvent[]) => items(events).map((i) => i.id);
const permutations = <T>(list: T[]): T[][] => (list.length < 2 ? [list] : list.flatMap((x, i) => permutations([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [x, ...rest])));

describe("проекция вопросов", () => {
  it("пустой журнал → []", () => {
    expect(queue([])).toEqual({ ok: true, items: [] });
  });

  it("последний снимок по seq; остаются только open", () => {
    expect(ids([changed(1, "q1"), changed(2, "q1", { status: "answered", rev: 2 })])).toEqual([]);
    expect(items([changed(2, "q1", { text: "новый", rev: 2 }), changed(1, "q1")])).toEqual([
      { kind: "question", id: "q1", created_at: 10, question: row("q1", { text: "новый", rev: 2 }) },
    ]);
  });

  it.each(["answered", "expired", "superseded"])("статус %s в очередь не попадает", (status) => {
    expect(ids([changed(1, "q1", { status })])).toEqual([]);
  });

  it("порядок — created_at, затем идентификатор сравнением строк", () => {
    const events = [changed(1, "b", { created_at: 5 }), changed(2, "a", { created_at: 7 }), changed(3, "a2", { created_at: 5 }), changed(4, "B", { created_at: 5 })];
    expect(ids(events)).toEqual(["B", "a2", "b", "a"]);
  });

  it("прочие события журнала не влияют", () => {
    expect(ids([changed(1, "q1"), event(2, "question.superseded", { questionId: "q1" }), event(3, "task.create", "не json")])).toEqual(["q1"]);
  });

  it("любые перестановки и повторы событий дают побайтно тот же результат", () => {
    const events = [changed(1, "q1"), changed(2, "q2"), changed(3, "q1", { status: "answered", rev: 2 }), opened(4), changed(5, "q3", { created_at: 1 })];
    const expected = JSON.stringify(queue(events));
    for (const order of permutations(events)) expect(JSON.stringify(queue([...order, ...order.slice(0, 3), ...order]))).toBe(expected);
    expect(ids(events)).toEqual(["q3", "q2", "i1"]);
  });
});

describe("(7) строки сверки без вопроса", () => {
  it("reconcile.opened с question_id = null без решения → строка", () => {
    expect(items([opened(4)])).toEqual([
      { kind: "reconcile", id: "i1", created_at: 400, round: 4, intent_kind: "send", attempt_id: null, dispatch_id: null, project_id: "p1", candidates: [] },
    ]);
  });

  it("без проекта — общая очередь", () => {
    expect(items([opened(4, { scope: {} })])[0]).toMatchObject({ project_id: null });
  });

  it("с непустым question_id отдельной строки нет", () => {
    expect(ids([changed(1, "question:x"), opened(2, { question_id: "question:x" })])).toEqual(["question:x"]);
  });

  it("решение с seq открытия снимает строку, в любом порядке поступления", () => {
    expect(ids([opened(4), resolved(5, 4)])).toEqual([]);
    expect(ids([resolved(5, 4), opened(4)])).toEqual([]);
  });

  it("решение другого раунда или другого узла строку не снимает", () => {
    expect(ids([opened(4), resolved(5, 3)])).toEqual(["i1"]);
    expect(ids([opened(4), resolved(5, 4, "n2")])).toEqual(["i1"]);
    expect(ids([opened(4, {}, "n2"), resolved(5, 4, "n2")])).toEqual([]);
  });

  it("одна строка на намерение: действует последний раунд; старый не всплывает после решения нового", () => {
    const rounds = [opened(4), opened(6, { candidates: [{ node_id: "n1", thread_id: "t1", verdict: "owned", deleted: false }] })];
    expect(items(rounds).map((i) => i.kind === "reconcile" && i.round)).toEqual([6]);
    expect(ids([...rounds, resolved(7, 6)])).toEqual([]);
    expect(ids([...rounds].reverse())).toEqual(["i1"]);
  });

  it("последний раунд уже с вопросом — отдельной строки нет", () => {
    expect(ids([opened(4), opened(6, { question_id: "question:x" })])).toEqual([]);
  });

  it("одно намерение на разных узлах — две строки", () => {
    expect(ids([opened(4), opened(5, {}, "n2")])).toEqual(["i1", "i1"]);
  });
});

describe("вердикт recorded (D533): событие, которое пишет P3D-03e", () => {
  // Литерал: 03e в эту ветку не влита. Писатель — `openReconcileRound` и `recordedCandidate` в
  // imperium/p3d/03e @ 939709d54, plugins/imperium/src/core/orchestration/dispatch/registry.ts.
  const candidates = [
    { node_id: "n1", thread_id: "t1", verdict: "owned", deleted: false },
    { node_id: "n1", thread_id: "t2", verdict: "recorded", deleted: false },
  ];
  const round = (question_id: string | null) =>
    opened(2, { intent_id: "o1", kind: "spawn", attempt_id: "a1", dispatch_id: "d1", dispatch_rev: 3, question_id, candidates });

  it("раунд с вопросом о дубликате не ломает очередь и отдельной строки не даёт", () => {
    expect(ids([changed(1, "q1"), round("question:duplicate_thread_needs_owner:d1")])).toEqual(["q1"]);
  });

  it("раунд без вопроса — строка сверки, кандидаты как записаны", () => {
    expect(items([round(null)])).toMatchObject([{ kind: "reconcile", id: "o1", candidates }]);
  });
});

describe("(8) повреждённое тело события → projection_invalid, частичной очереди нет", () => {
  const invalid = { ok: false, code: "projection_invalid" };
  const partial = row("q9");
  delete partial.blocks_json;
  const BAD: [string, AttentionEvent][] = [
    ["не JSON", event(2, "question.changed", "{")],
    ["тела нет", { ...changed(2, "q9"), payload_json: null }],
    ["строка без колонки", event(2, "question.changed", partial)],
    ["лишнее поле", event(2, "question.changed", { ...row("q9"), extra: 1 })],
    ["неизвестный статус", changed(2, "q9", { status: "draft" })],
    ["ревизия не число", changed(2, "q9", { rev: "2" })],
    ["открытие без intent_id", event(2, "reconcile.opened", { question_id: null })],
    ["открытие с неизвестным видом", opened(2, { kind: "other" })],
    ["решение без opened_seq", event(2, "reconcile.resolve", { decision: "cancel" })],
  ];
  it.each(BAD)("%s", (_name, bad) => {
    expect(queue([changed(1, "q1"), bad])).toEqual(invalid);
    expect(queue([bad, changed(3, "q9")])).toEqual(invalid);
  });

  it("лишнее поле в чужом событии открытия строку не ломает", () => {
    expect(ids([opened(2, { added_later: true })])).toEqual(["i1"]);
  });
});
