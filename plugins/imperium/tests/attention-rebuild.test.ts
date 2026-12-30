// P6B-07 (5), (6): пересборка проекции из настоящего журнала и догоняющий снимок строк, записанных в обход функций.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { createUnitOfWork, type Tx, type UnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { answerQuestion, expireQuestions, openQuestion, type QuestionContext } from "../src/core/observability/attention/questions.ts";
import {
  applyAttentionEvent, attentionEvents, attentionQueue, emptyAttention, rebuildAttention, snapshotQuestions,
} from "../src/core/observability/attention/projection.ts";

let st: TestStorage;
let uow: UnitOfWork;
let seq: number;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
  seq = 0;
});
afterEach(() => st.close());

const ctx = (now: number): QuestionContext => ({ now, actor: { kind: "identity", id: "owner" }, originNodeId: "n1", correlationId: "cr1", newId: () => `id-${++seq}` });
const run = <T>(fn: (tx: Tx) => T) => {
  const r = uow.run(fn);
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.value;
};
const ask = (key: string, now: number, over: Record<string, unknown> = {}) =>
  run((tx) => openQuestion(tx, ctx(now), {
    campaign_id: "c1", dedupe_key: key, text: `вопрос ${key}`, options: [{ id: "a", label: "Да", consequence: "x" }], blocks: ["t1"], kind: "routine", ...over,
  }));
const rebuild = () => uow.read(rebuildAttention);
const queueIds = () => {
  const r = rebuild();
  if (!r.ok) throw new Error(r.code);
  return r.items.map((i) => i.id);
};
/** Накопленная проекция: события подаются по мере появления, каждое дважды. */
const accumulator = () => {
  const state = emptyAttention();
  let last = 0;
  return () => {
    for (const e of uow.read(attentionEvents).filter((x) => x.seq > last)) {
      applyAttentionEvent(state, e);
      applyAttentionEvent(state, e);
      last = e.seq;
    }
    return attentionQueue(state);
  };
};
const changedCount = () => st.port.get<{ n: number }>("SELECT COUNT(*) AS n FROM event WHERE action = 'question.changed'")?.n;
const raw = (id: string, at = 5) =>
  st.port.run(
    "INSERT INTO question (id, campaign_id, addressee, text, options_json, blocks_json, status, created_at, updated_at, created_by) VALUES (?, 'c1', 'owner', 'сверка', '{\"code\":\"x\"}', '[\"t1\"]', 'open', ?, ?, 'orchestration')",
    [id, at, at],
  );
const id = (key: string) => `ask:["c1","${key}"]`;

describe("(5) пересборка", () => {
  it("три открыты, один отвечен, другой истёк: накопленная проекция побайтно равна построенной заново", () => {
    const accumulated = accumulator();
    ask("z", 3);
    accumulated();
    ask("b", 2);
    ask("a", 2, { expires_at: 20 });
    accumulated();
    run((tx) => answerQuestion(tx, ctx(11), { campaign_id: "c1", question_id: id("z"), option_id: "a", expected_rev: 1 }));
    accumulated();
    run((tx) => expireQuestions(tx, ctx(20), "c1"));
    const after = accumulated();
    expect(JSON.stringify(after)).toBe(JSON.stringify(rebuild()));
    expect(queueIds()).toEqual([id("b")]);
  });

  it("порядок — по created_at, затем по идентификатору; полная строка берётся из журнала", () => {
    ask("z", 1);
    ask("b", 2);
    ask("a", 2);
    expect(queueIds()).toEqual([id("z"), id("a"), id("b")]);
    const r = rebuild();
    expect(r.ok && r.items[0]).toEqual({ kind: "question", id: id("z"), created_at: 1, question: st.port.get("SELECT * FROM question WHERE id = ?", [id("z")]) });
  });

  it("проекция не читает таблицу question: расхождение таблицы и журнала её не меняет", () => {
    ask("a", 2);
    const before = JSON.stringify(rebuild());
    st.port.run("UPDATE question SET status = 'answered', text = 'в обход', rev = 9");
    expect(JSON.stringify(rebuild())).toBe(before);
    st.port.run("DELETE FROM question");
    expect(JSON.stringify(rebuild())).toBe(before);
  });
});

describe("(6) догоняющий снимок", () => {
  const catchUp = () => run((tx) => snapshotQuestions(tx, ctx(30)));

  it("вставленный в обход вопрос появляется после вызова; повторный вызов — событий +0", () => {
    raw("question:binding_conflict:d1");
    expect(queueIds()).toEqual([]);
    expect(catchUp()).toBe(1);
    expect(queueIds()).toEqual(["question:binding_conflict:d1"]);
    expect(catchUp()).toBe(0);
    expect(changedCount()).toBe(1);
  });

  it("строка, изменённая в обход, даёт ровно одно новое событие", () => {
    ask("a", 2);
    raw("question:x");
    expect(catchUp()).toBe(1);
    st.port.run("UPDATE question SET status = 'superseded', updated_at = 31, rev = rev + 1 WHERE id = 'question:x'");
    expect(catchUp()).toBe(1);
    expect(catchUp()).toBe(0);
    expect(queueIds()).toEqual([id("a")]);
  });

  it("строки, записанные функциями модуля, догонять не нужно", () => {
    ask("a", 2);
    expect(catchUp()).toBe(0);
  });
});
