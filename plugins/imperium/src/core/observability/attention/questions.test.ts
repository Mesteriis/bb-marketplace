// P6B-07: открытие, ответ, срок без согласия. Сквозной литерал и таблица исходов карточки; часы подаёт вызывающий.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createUnitOfWork, type Tx, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { rebuildAttention } from "./projection.ts";
import { answerQuestion, expireQuestions, openQuestion, type QuestionContext } from "./questions.ts";

type Raw = Record<string, unknown>;
const ID = 'ask:["c1","k"]';
const INPUT = (): Raw => ({
  campaign_id: "c1", dedupe_key: "k", text: "Продолжать?",
  options: [{ id: "a", label: "Да", consequence: "Работа продолжится" }], blocks: ["t1"], expires_at: 20, kind: "routine",
});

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

const ctx = (now = 10, author = "owner", over: Partial<QuestionContext> = {}): QuestionContext => ({
  now, actor: { kind: "identity", id: author }, originNodeId: "n1", correlationId: "cr1", newId: () => `id-${++seq}`, ...over,
});
const run = <T>(fn: (tx: Tx) => T) => {
  const r = uow.run(fn);
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.value;
};
const open = (input: Raw = INPUT(), at = ctx()) => run((tx) => openQuestion(tx, at, input));
const answer = (now: number, over: Raw = {}) =>
  uow.run((tx) => answerQuestion(tx, ctx(now), { campaign_id: "c1", question_id: ID, option_id: "a", expected_rev: 1, ...over }));
const questions = () => st.port.all<Raw>("SELECT * FROM question ORDER BY id");
const decisions = () => st.port.all<Raw>("SELECT * FROM decision");
const events = () =>
  st.port.all<{ action: string; reason: string | null; result: string; payload_json: string; entity_refs_json: string }>(
    "SELECT action, reason, result, payload_json, entity_refs_json FROM event ORDER BY seq",
  );
/** Всё, что меняет модуль: для проверок «+0». */
const snapshot = () => [questions(), decisions(), events()];

describe("(1) сквозной литерал", () => {
  it("открытие: строка, признак «создан», одно событие с полной строкой", () => {
    const r = open();
    const row = {
      id: ID, campaign_id: "c1", addressee: "owner", text: "Продолжать?",
      options_json: '{"kind":"routine","options":[{"consequence":"Работа продолжится","id":"a","label":"Да"}],"v":1}',
      recommendation: null, blocks_json: '["t1"]', status: "open", expires_policy: '{"at":20}', rev: 1,
      created_at: 10, updated_at: 10, created_by: "owner",
    };
    expect(r).toEqual({ ok: true, created: true, question: row });
    expect(questions()).toEqual([row]);
    expect(events().map((e) => [e.action, e.result, JSON.parse(e.payload_json)])).toEqual([["question.changed", "open", row]]);
    expect(JSON.parse(events()[0]!.entity_refs_json)).toEqual([{ type: "question", id: ID, rev: 1 }]);
  });

  it("повтор того же входа: строка одна, признак ложен, событий +0", () => {
    open();
    const before = snapshot();
    const r = open(INPUT(), ctx(15));
    expect(r.ok && r.created).toBe(false);
    expect(snapshot()).toEqual(before);
  });

  it("ответ a с ревизией 1 при now = 19 → answered, rev 2, одно решение, одно событие", () => {
    open();
    const r = answer(19);
    expect(r.ok && r.value).toMatchObject({ ok: true, outcome: "answered", question: { id: ID, status: "answered", rev: 2, blocks_json: '["t1"]' } });
    expect(decisions()).toEqual([
      {
        id: expect.any(String), campaign_id: "c1", kind: "question.answer", subject_json: `{"option_id":"a","question_id":${JSON.stringify(ID)}}`,
        basis: null, authorized_by: "user", affected_json: '["t1"]', decided_at: 19, created_at: 19, updated_at: 19, created_by: "owner",
      },
    ]);
    expect(events()).toHaveLength(2);
    expect(JSON.parse(events()[1]!.payload_json)).toEqual(questions()[0]);
    expect(JSON.parse(events()[1]!.entity_refs_json)).toEqual([
      { type: "question", id: ID, rev: 2 },
      { type: "decision", id: decisions()[0]!.id, rev: 1 },
    ]);
  });

  it("независимая проба: ответ при now = 20 → expired, решений 0", () => {
    open();
    const r = answer(20);
    expect(r.ok && r.value).toMatchObject({ ok: true, outcome: "expired_rejected", question: { status: "expired", rev: 2 } });
    expect(decisions()).toEqual([]);
    expect(events().map((e) => [e.result, e.reason])).toEqual([["open", null], ["expired", "expired_rejected"]]);
  });
});

describe("(2) один ключ, иной вход или автор", () => {
  const OTHER: [string, Raw][] = [
    ["другой текст", { text: "Остановить?" }],
    ["другой срок", { expires_at: 21 }],
    ["без срока", { expires_at: undefined }],
    ["другой вид", { kind: "dangerous" }],
    ["другие задачи", { blocks: ["t2"] }],
    ["другой вариант", { options: [{ id: "a", label: "Нет", consequence: "Стоп" }] }],
    ["рекомендация", { recommendation: "a" }],
  ];
  it.each(OTHER)("%s → question_conflict, строка одна", (_name, over) => {
    open();
    const before = snapshot();
    expect(open({ ...INPUT(), ...over })).toEqual({ ok: false, code: "question_conflict" });
    expect(snapshot()).toEqual(before);
  });

  it("другой автор → question_conflict", () => {
    open();
    expect(open(INPUT(), ctx(10, "agent-1"))).toEqual({ ok: false, code: "question_conflict" });
  });

  it("порядок и повторы blocks вход не меняют", () => {
    open({ ...INPUT(), blocks: ["t2", "t1"] });
    const r = open({ ...INPUT(), blocks: ["t1", "t2", "t1"] });
    expect(r.ok && [r.created, r.question.blocks_json]).toEqual([false, '["t1","t2"]']);
  });
});

describe("открытие: вход не по форме", () => {
  const BAD: [string, Raw][] = [
    ["пустой campaign_id", { campaign_id: "" }],
    ["пустой ключ", { dedupe_key: " " }],
    ["пустой текст", { text: "" }],
    ["нет вариантов", { options: [] }],
    ["повтор id варианта", { options: [{ id: "a", label: "Да", consequence: "x" }, { id: "a", label: "Нет", consequence: "y" }] }],
    ["пустая подпись", { options: [{ id: "a", label: "", consequence: "x" }] }],
    ["нет последствия", { options: [{ id: "a", label: "Да" }] }],
    ["лишнее поле варианта", { options: [{ id: "a", label: "Да", consequence: "x", auto: true }] }],
    ["рекомендация не из вариантов", { recommendation: "b" }],
    ["blocks не список", { blocks: "t1" }],
    ["пустой идентификатор задачи", { blocks: [""] }],
    ["срок не целый", { expires_at: 1.5 }],
    ["срок отрицательный", { expires_at: -1 }],
    ["вид вне перечня", { kind: "auto" }],
    ["лишнее поле", { default_option: "a" }],
  ];
  it.each(BAD)("%s → invalid_payload, +0", (_name, over) => {
    const before = snapshot();
    expect(open({ ...INPUT(), ...over })).toEqual({ ok: false, code: "invalid_payload" });
    expect(snapshot()).toEqual(before);
  });

  it("без срока и без задач: expires_policy NULL, blocks_json []", () => {
    const r = open({ ...INPUT(), expires_at: undefined, blocks: [] });
    expect(r.ok && [r.question.expires_policy, r.question.blocks_json]).toEqual([null, "[]"]);
  });
});

describe("(4) таблица исходов ответа", () => {
  const value = (r: ReturnType<typeof answer>) => (r.ok ? r.value : { ok: false, code: r.error.code });
  const unchanged = (act: () => unknown, expected: unknown) => {
    const before = snapshot();
    expect(act()).toEqual(expected);
    expect(snapshot()).toEqual(before);
  };
  const refused = (code: string) => ({ ok: false, code });

  it("1: вопроса нет → scope_mismatch", () => {
    unchanged(() => value(answer(11)), refused("scope_mismatch"));
  });

  it("1: вопрос чужой кампании → scope_mismatch", () => {
    open();
    unchanged(() => value(answer(11, { campaign_id: "c2" })), refused("scope_mismatch"));
  });

  it("1: системный вопрос сверки не закрывается → scope_mismatch", () => {
    st.port.run("INSERT INTO question (id, campaign_id, addressee, text, options_json, status, created_at, updated_at, created_by) VALUES ('question:binding_conflict:d1', 'c1', 'owner', 'т', '{\"options\":[{\"id\":\"a\"}]}', 'open', 1, 1, 'x')");
    unchanged(() => value(answer(11, { question_id: "question:binding_conflict:d1" })), refused("scope_mismatch"));
  });

  it.each([
    ["нет варианта", { option_id: "b" }],
    ["option_id не строка", { option_id: 1 }],
    ["expected_rev не целое", { expected_rev: "1" }],
    ["лишнее поле", { force: true }],
    ["question_id не строка", { question_id: 5 }],
  ] as [string, Raw][])("2: %s → invalid_payload", (_name, over) => {
    open();
    unchanged(() => value(answer(11, over)), refused("invalid_payload"));
  });

  it("3: уже отвечен → question_closed; строка 2 раньше строки 3", () => {
    open();
    answer(11);
    unchanged(() => value(answer(12, { expected_rev: 2 })), refused("question_closed"));
    unchanged(() => value(answer(12, { option_id: "b" })), refused("invalid_payload"));
  });

  it("4: чужая ревизия → конфликт ревизии, даже после срока", () => {
    open();
    unchanged(() => value(answer(11, { expected_rev: 2 })), refused("conflict"));
    unchanged(() => value(answer(20, { expected_rev: 2 })), refused("conflict"));
  });

  it("5: после срока → expired для любого вида, согласия нет", () => {
    open({ ...INPUT(), kind: "dangerous" });
    expect(value(answer(1000))).toMatchObject({ outcome: "expired_rejected" });
    expect(decisions()).toEqual([]);
  });

  it("6: без срока ответ принимается в любое время", () => {
    open({ ...INPUT(), expires_at: undefined });
    expect(value(answer(10 ** 12))).toMatchObject({ outcome: "answered" });
  });

  it("испорченный срок в строке: ответ отклонён, согласия нет", () => {
    open();
    st.port.run("UPDATE question SET expires_policy = '{\"at\":\"never\"}'");
    unchanged(() => value(answer(11)), refused("invalid_payload"));
  });
});

describe("(3) истечение сроков кампании", () => {
  const expire = (now: number, campaign = "c1") => run((tx) => expireQuestions(tx, ctx(now), campaign));

  it("dangerous со сроком 20: при now = 19 без изменений, при 20 — expired_rejected, решений 0", () => {
    open({ ...INPUT(), kind: "dangerous" });
    const before = snapshot();
    expect(expire(19)).toEqual([]);
    expect(snapshot()).toEqual(before);
    expect(expire(20)).toEqual([ID]);
    expect(questions()[0]).toMatchObject({ status: "expired", rev: 2, updated_at: 20 });
    expect(events().at(-1)).toMatchObject({ reason: "expired_rejected", result: "expired" });
    expect(decisions()).toEqual([]);
    expect(expire(30)).toEqual([]);
  });

  it("только открытые вопросы своей кампании со сроком", () => {
    open();
    open({ ...INPUT(), dedupe_key: "forever", expires_at: undefined });
    open({ ...INPUT(), campaign_id: "c2" });
    open({ ...INPUT(), dedupe_key: "later", expires_at: 100 });
    expect(expire(50)).toEqual([ID]);
    expect(questions().filter((q) => q.status === "open")).toHaveLength(3);
  });

  it("после истечения ответ → question_closed", () => {
    open();
    expire(20);
    const r = answer(21, { expected_rev: 2 });
    expect(r.ok && r.value).toEqual({ ok: false, code: "question_closed" });
  });
});

describe("(9) атомарность: сбой записи события", () => {
  const block = () => st.port.run("CREATE TRIGGER no_event BEFORE INSERT ON event BEGIN SELECT RAISE(ABORT, 'нет'); END");

  it("открытие: строки вопроса нет", () => {
    block();
    expect(uow.run((tx) => openQuestion(tx, ctx(), INPUT())).ok).toBe(false);
    expect(questions()).toEqual([]);
  });

  it("ответ: вопрос открыт, решения нет", () => {
    open();
    block();
    expect(answer(11).ok).toBe(false);
    expect(questions()[0]).toMatchObject({ status: "open", rev: 1 });
    expect(decisions()).toEqual([]);
  });

  it("отказ самого журнала (нет correlation_id): строк и решений нет", () => {
    expect(uow.run((tx) => openQuestion(tx, ctx(10, "owner", { correlationId: "" }), INPUT())).ok).toBe(false);
    expect(questions()).toEqual([]);
  });
});

describe("время вызывающего — целое число миллисекунд: отказ до записи", () => {
  const refused = { ok: false, code: "invalid_payload" };
  const BAD = [10.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53];

  it.each(BAD)("открытие при now = %s", (now) => {
    expect(open(INPUT(), ctx(now))).toEqual(refused);
    expect(snapshot()).toEqual([[], [], []]);
  });

  it.each(BAD)("ответ при now = %s: строка, решения и события прежние, очередь читается", (now) => {
    open();
    const before = snapshot();
    const r = answer(now);
    expect(r.ok && r.value).toEqual(refused);
    expect(snapshot()).toEqual(before);
    expect(rebuildAttention(st.port)).toMatchObject({ ok: true, items: [{ kind: "question", id: ID }] });
  });
});

describe("одинокий суррогат во входе открытия: SQLite сохранил бы U+FFFD", () => {
  const option = { id: "a", label: "Да", consequence: "Работа продолжится" };
  const LONE: [string, Raw][] = [
    ["text", { text: "что\uD800" }],
    ["dedupe_key", { dedupe_key: "k\uDC00" }],
    ["campaign_id", { campaign_id: "c\uD800" }],
    ["id варианта", { options: [{ ...option, id: "a\uD800" }] }],
    ["подпись варианта", { options: [{ ...option, label: "\uDC00" }] }],
    ["последствие", { options: [{ ...option, consequence: "x\uD800y" }] }],
    ["задача в blocks", { blocks: ["t\uD800"] }],
  ];

  it.each(LONE)("%s", (_field, over) => {
    expect(open({ ...INPUT(), ...over })).toEqual({ ok: false, code: "invalid_payload" });
    expect(snapshot()).toEqual([[], [], []]);
  });

  it("пара суррогатов (эмодзи) принимается, повтор — тот же вопрос", () => {
    const input = { ...INPUT(), text: "Продолжать? \uD83D\uDE42" };
    open(input);
    const r = open(input, ctx(15));
    expect(r).toMatchObject({ ok: true, created: false, question: { text: "Продолжать? 🙂" } });
  });
});
