// P3A-05, проверка (5): SHA-256, каноническая запись, хэш события, проверка цепочки по источнику.
// Ожидаемые значения — литералы: векторы SHA-256 из FIPS 180-4 и вывод `shasum -a 256` по литеральной строке.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { canonicalJson, CanonicalJsonError, checkRecord, computeEventHash, GENESIS_HASH, scanChain, sha256Hex, verifyChain } from "./hash-chain.ts";
import { appendEvent, saveJournalCheckpoints, verifyJournal, type EventInput } from "./journal.ts";
import type { SqlParams, SqlReader } from "./sql-port.ts";
import { createUnitOfWork } from "./unit-of-work.ts";

describe("sha256Hex", () => {
  it.each([
    ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
    ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
    ["abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"],
    ["é", "4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c"],
    ["a".repeat(55), "9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318"],
    ["a".repeat(56), "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a"],
    ["a".repeat(64), "ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb"],
  ])("вектор %#", (input, hex) => {
    expect(sha256Hex(input)).toBe(hex);
  });
});

describe("canonicalJson", () => {
  it("ключи по алфавиту, без пробелов, вложенность сохраняется", () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: null }] })).toBe('{"a":[2,{"c":null,"d":1}],"b":1}');
  });
  it.each([
    ["undefined в массиве", [1, undefined]],
    ["undefined сверху", undefined],
    ["Date", { at: new Date(5) }],
    ["Map", new Map([["a", 1]])],
    ["Set", [new Set([1])]],
    ["экземпляр класса", new (class Foo { x = 1; })()],
    ["функция", { f: () => 1 }],
    ["bigint", { n: 1n }],
    ["symbol", { s: Symbol("s") }],
  ])("%s отвергается CanonicalJsonError", (_name, value) => {
    expect(() => canonicalJson(value)).toThrow(CanonicalJsonError);
  });
  it("N-2: undefined у ключа объекта пропускается, остальное сохраняется", () => {
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
    expect(canonicalJson({ x: { y: undefined } })).toBe('{"x":{}}');
  });
  it("D-7: разреженный массив, массив с лишним свойством, символ, неперечислимое поле, геттер, цикл отвергаются", () => {
    const sym = { [Symbol("k")]: 1 };
    const hidden = Object.defineProperty({ a: 1 }, "h", { value: 2, enumerable: false });
    const getter = { get g() { return 1; } };
    const cyc: Record<string, unknown> = { a: 1 };
    cyc.self = cyc;
    const arrCyc: unknown[] = [];
    arrCyc.push(arrCyc);
    const withProp = Object.assign([1], { extra: 2 });
    for (const bad of [new Array(2), [1, , 3], sym, hidden, getter, cyc, arrCyc, withProp]) {
      expect(() => canonicalJson(bad)).toThrow(CanonicalJsonError);
    }
    expect(() => canonicalJson(cyc)).toThrow(/цикл/);
  });
  it("общий (не цикличный) подобъект, встречающийся дважды, допустим", () => {
    const shared = { v: 1 };
    expect(canonicalJson({ a: shared, b: shared })).toBe('{"a":{"v":1},"b":{"v":1}}');
  });
  it("слишком глубокая вложенность — CanonicalJsonError, а не RangeError", () => {
    let deep: unknown = 1;
    for (let i = 0; i < 20000; i++) deep = [deep];
    expect(() => canonicalJson(deep)).toThrow(CanonicalJsonError);
  });
  it("объект без прототипа допустим", () => {
    expect(canonicalJson(Object.assign(Object.create(null), { a: 1 }))).toBe('{"a":1}');
  });
  it("NaN и Infinity отвергаются", () => {
    expect(() => canonicalJson({ a: Number.NaN })).toThrow();
    expect(() => canonicalJson([Number.POSITIVE_INFINITY])).toThrow();
  });
});

describe("computeEventHash", () => {
  it("совпадает с SHA-256 канонической строки (вручную посчитанный литерал)", () => {
    expect(GENESIS_HASH).toBe("0".repeat(64));
    expect(
      computeEventHash({
        prevHash: GENESIS_HASH, id: "e1", originNodeId: "n1", originSeq: 1, action: "task.created",
        entityRefs: [{ type: "task", id: "t1", rev: 1 }], payload: { k: "v" },
      }),
    ).toBe("cd37d13f8d60aeb9f5197a7c8eb1a8dc0bbc93b44e3eb061cdfb691a121b9297");
  });
});

describe("verifyChain", () => {
  let st: TestStorage;
  beforeEach(() => {
    st = createTestStorage();
    expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  });
  afterEach(() => st.close());

  const insert = (seq: number, prev: string, id: string, payload: string): string => {
    const hash = computeEventHash({
      prevHash: prev, id, originNodeId: "n1", originSeq: seq, action: "a", entityRefs: [], payload: JSON.parse(payload),
    });
    st.port.run(
      "INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, prev_hash, hash, action, entity_refs_json, result, payload_json, created_at, updated_at, created_by) VALUES (?, 'n1', ?, 1, 1, 'observed', ?, ?, 'a', '[]', 'ok', ?, 1, 1, 'x')",
      [id, seq, prev, hash, payload],
    );
    return hash;
  };

  it("нетронутая цепочка → ok; пустой источник → ok", () => {
    const h1 = insert(1, GENESIS_HASH, "e1", '{"v":1}');
    const h2 = insert(2, h1, "e2", '{"v":2}');
    insert(3, h2, "e3", '{"v":3}');
    expect(verifyChain(st.port, "n1")).toEqual({ ok: true });
    expect(verifyChain(st.port, "нет-такого")).toEqual({ ok: true });
  });

  it("подмена payload события №3 → firstBadSeq 3", () => {
    const h1 = insert(1, GENESIS_HASH, "e1", '{"v":1}');
    const h2 = insert(2, h1, "e2", '{"v":2}');
    insert(3, h2, "e3", '{"v":3}');
    st.port.run("DROP TRIGGER event_no_update"); // имитация порчи в обход триггера
    st.port.run("UPDATE event SET payload_json = '{\"v\":999}' WHERE origin_seq = 3");
    expect(verifyChain(st.port, "n1")).toEqual({ ok: false, firstBadSeq: 3 });
  });

  it("разрыв prev_hash у №2 → firstBadSeq 2; пустой hash → плохая запись", () => {
    const h1 = insert(1, GENESIS_HASH, "e1", '{"v":1}');
    insert(2, "f".repeat(64), "e2", '{"v":2}');
    expect(h1).toHaveLength(64);
    expect(verifyChain(st.port, "n1")).toEqual({ ok: false, firstBadSeq: 2 });
    st.port.run("DROP TRIGGER event_no_update");
    st.port.run("UPDATE event SET hash = NULL WHERE origin_seq = 1");
    expect(verifyChain(st.port, "n1")).toEqual({ ok: false, firstBadSeq: 1 });
  });

  it("первая запись с prev_hash, отличным от константы → firstBadSeq 1", () => {
    insert(1, "a".repeat(64), "e1", '{"v":1}');
    expect(verifyChain(st.port, "n1")).toEqual({ ok: false, firstBadSeq: 1 });
  });
});

// P3A-05c: формат 2. Ожидаемые хэши — литералы карточки, вычисленные `shasum` от канонической строки, не кодом ядра.
const V2_HASH = "1f99cf8bf32ff3e288e7ed26125978a63e689493fc82302be6523db7219e558e";
const V1_HASH = "4dbc533535f5db7cd42a7a23f62607ae6bf8a2c5591bacbae4c578238669f139";
const MALLORY_HASH = "6da93dbb09e98ddc9f837bdbf60ab2869212e8ce1839b3ec49a40c78db270ffa";

const FIRST: EventInput = {
  id: "e1", originNodeId: "n1", sourceTs: 1000, receivedTs: 5000, confidence: "observed", actor: { kind: "user", id: "owner" },
  action: "task.create", commandId: "c1", correlationId: "k1", entityRefs: [{ type: "task", id: "t1", rev: 1 }], result: "ok",
  payload: { title: "A" },
};
const SECOND: EventInput = { ...FIRST, id: "e2", action: "task.update", commandId: "c2", payload: { title: "B" } };

describe("формат 2 (P3A-05c)", () => {
  let st: TestStorage;
  beforeEach(() => {
    st = createTestStorage();
    expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  });
  afterEach(() => st.close());

  const append = (event: EventInput): void => {
    expect(createUnitOfWork(st.port, () => null).run((tx) => void appendEvent(tx, event))).toMatchObject({ ok: true });
  };
  /** Строка прежнего формата — как её писала прежняя версия: семь полей в хэше. */
  const insertFirstAsFormat1 = (): void => {
    st.port.run(
      "INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, prev_hash, hash, actor_json, action, command_id, correlation_id, entity_refs_json, result, payload_json, created_at, updated_at, created_by, hash_format) " +
        "VALUES ('e1', 'n1', 1, 1000, 5000, 'observed', ?, ?, '{\"id\":\"owner\",\"kind\":\"user\"}', 'task.create', 'c1', 'k1', '[{\"id\":\"t1\",\"rev\":1,\"type\":\"task\"}]', 'ok', '{\"title\":\"A\"}', 5000, 5000, 'owner', 1)",
      [GENESIS_HASH, V1_HASH],
    );
  };
  const corrupt = (assignment: string, seq: number): void => {
    st.port.run("DROP TRIGGER IF EXISTS event_no_update"); // имитация порчи в обход триггера
    st.port.run(`UPDATE event SET ${assignment} WHERE origin_seq = ${seq}`);
  };
  const stored = (seq: number) => st.port.get<{ prev_hash: string; hash: string; hash_format: number }>("SELECT prev_hash, hash, hash_format FROM event WHERE origin_seq = ?", [seq])!;
  const expectBad = (seq: number): void => {
    const { hash } = stored(seq);
    expect(scanChain(st.port, "n1")).toEqual({ ok: false, firstBadSeq: seq });
    expect(checkRecord(st.port, "n1", seq, hash)).toBe("mismatch");
  };

  it("(1) сквозной литерал: запись формата 2 и тот же состав формулой формата 1", () => {
    append(FIRST);
    expect(stored(1)).toEqual({ prev_hash: "0".repeat(64), hash: V2_HASH, hash_format: 2 });
    expect(verifyChain(st.port, "n1")).toEqual({ ok: true });
    expect(checkRecord(st.port, "n1", 1, V2_HASH)).toBe("ok");
  });

  it("(1) строка формата 1 с литералом прежней формулы проходит проверку", () => {
    insertFirstAsFormat1();
    expect(verifyChain(st.port, "n1")).toEqual({ ok: true });
    expect(checkRecord(st.port, "n1", 1, V1_HASH)).toBe("ok");
  });

  it("(1) подменённый автор при прежнем хэше не проходит; его хэш — другой литерал", () => {
    append(FIRST);
    corrupt(`actor_json = '{"id":"mallory","kind":"user"}'`, 1);
    expectBad(1);
    corrupt(`hash = '${MALLORY_HASH}'`, 1);
    expect(verifyChain(st.port, "n1")).toEqual({ ok: true });
  });

  it.each([
    ["actor_json", `actor_json = '{"id":"mallory","kind":"user"}'`],
    ["reason", "reason = 'x'"],
    ["permission_json", `permission_json = '{"p":1}'`],
    ["command_id", "command_id = 'c9'"],
    ["correlation_id", "correlation_id = 'k9'"],
    ["causation_id", "causation_id = 'z9'"],
    ["result", "result = 'denied'"],
    ["confidence", "confidence = 'reported'"],
    ["source_ts", "source_ts = 1001"],
  ])("(2) изменено поле %s → вторая запись испорчена", (_field, assignment) => {
    append(FIRST);
    append(SECOND);
    expect(verifyChain(st.port, "n1")).toEqual({ ok: true });
    corrupt(assignment, 2);
    expectBad(2);
  });

  it.each([["received_ts = 9"], ["created_at = 9"], ["updated_at = 9"]])("(3) непокрытое %s проверку не ломает", (assignment) => {
    append(FIRST);
    const { hash } = stored(1);
    corrupt(assignment, 1);
    expect(verifyChain(st.port, "n1")).toEqual({ ok: true });
    expect(checkRecord(st.port, "n1", 1, hash)).toBe("ok");
  });

  it("(4) понижение формата 2 → 1 обнаруживается", () => {
    append(FIRST);
    corrupt("hash_format = 1", 1);
    expectBad(1);
  });

  it("(4) повышение формата 1 → 2 обнаруживается", () => {
    insertFirstAsFormat1();
    corrupt("hash_format = 2", 1);
    expectBad(1);
  });

  it.each([0, 3])("(4) неизвестный формат %d — запись испорчена, чем бы ни был её хэш", (format) => {
    for (const hash of [V1_HASH, V2_HASH]) {
      st.close();
      st = createTestStorage();
      runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 });
      insertFirstAsFormat1();
      corrupt(`hash_format = ${format}, hash = '${hash}'`, 1);
      expectBad(1);
    }
  });

  it("(4) формат NULL: база его не примет, а проверка считает такую строку испорченной", () => {
    insertFirstAsFormat1();
    expect(() => corrupt("hash_format = NULL", 1)).toThrow("NOT NULL constraint failed: event.hash_format");
    const withNull = <T,>(row: T): T => ({ ...row, hash_format: null });
    const reader: SqlReader = {
      get: <T,>(sql: string, params?: SqlParams) => withNull(st.port.get<T>(sql, params)),
      all: <T,>(sql: string, params?: SqlParams) => st.port.all<T>(sql, params).map(withNull),
    };
    expect(verifyChain(reader, "n1")).toEqual({ ok: false, firstBadSeq: 1 });
    expect(checkRecord(reader, "n1", 1, V1_HASH)).toBe("mismatch");
  });

  it("(5) смешанная цепочка: формат 1, за ним формат 2; порча первой называет её номер", () => {
    insertFirstAsFormat1();
    append(SECOND);
    expect(stored(2)).toMatchObject({ prev_hash: V1_HASH, hash_format: 2 });
    expect(verifyChain(st.port, "n1")).toEqual({ ok: true });
    corrupt(`payload_json = '{"title":"Z"}'`, 1);
    expect(verifyChain(st.port, "n1")).toEqual({ ok: false, firstBadSeq: 1 });
  });

  it.each(["actor_json", "permission_json"])("(8) нечитаемый %s: формат 2 — испорчена, формат 1 — не влияет", (column) => {
    insertFirstAsFormat1();
    corrupt(`${column} = '{'`, 1);
    expect(verifyChain(st.port, "n1")).toEqual({ ok: true });
    append(SECOND);
    corrupt(`${column} = '{'`, 2);
    expectBad(2);
  });

  /** Строка формата 1 с верной для формата 1 формулой и сцеплением — так её записал бы прежний код. */
  const insertFormat1 = (seq: number, prevHash: string, node = "n1"): string => {
    const id = `${node}-old-${seq}`;
    const hash = computeEventHash({ prevHash, id, originNodeId: node, originSeq: seq, action: "a", entityRefs: [], payload: null });
    st.port.run(
      "INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, prev_hash, hash, action, entity_refs_json, result, created_at, updated_at, created_by, hash_format) " +
        "VALUES (?, ?, ?, 1, 1, 'observed', ?, ?, 'a', '[]', 'ok', 1, 1, 'x', 1)",
      [id, node, seq, prevHash, hash],
    );
    return hash;
  };

  it("формат не убывает: чистая цепочка формата 1 верна", () => {
    insertFormat1(2, insertFormat1(1, GENESIS_HASH));
    expect(verifyChain(st.port, "n1")).toEqual({ ok: true });
    expect(checkRecord(st.port, "n1", 2, stored(2).hash)).toBe("ok");
  });

  it("формат не убывает: строка формата 1 в хвосте после формата 2 испорчена", () => {
    append(FIRST);
    insertFormat1(2, V2_HASH);
    expectBad(2);
  });

  it("формат не убывает: строка формата 1 между строками формата 2 испорчена", () => {
    append(FIRST);
    insertFormat1(2, V2_HASH);
    append(SECOND);
    expect(verifyChain(st.port, "n1")).toEqual({ ok: false, firstBadSeq: 2 });
  });

  it("формат не убывает: последняя строка понижена 2 → 1 с пересчитанным хэшем — испорчена", () => {
    append(FIRST);
    append(SECOND);
    const hash = computeEventHash({
      prevHash: V2_HASH, id: "e2", originNodeId: "n1", originSeq: 2, action: "task.update",
      entityRefs: [{ type: "task", id: "t1", rev: 1 }], payload: { title: "B" },
    });
    corrupt(`hash_format = 1, hash = '${hash}'`, 2);
    expectBad(2);
  });

  it("формат не убывает: счёт у каждого источника свой", () => {
    append(FIRST);
    const n2First = insertFormat1(1, GENESIS_HASH, "n2");
    insertFormat1(2, n2First, "n2");
    const n2Last = st.port.get<{ hash: string }>("SELECT hash FROM event WHERE origin_node_id = 'n2' AND origin_seq = 2")!.hash;
    expect(checkRecord(st.port, "n2", 2, n2Last)).toBe("ok");
    expect(scanChain(st.port, "n2", { seq: 1, hash: n2First })).toMatchObject({ ok: true });
    expect(verifyChain(st.port, "n2")).toEqual({ ok: true });
    expect(verifyChain(st.port, "n1")).toEqual({ ok: true });
  });

  it("формат не убывает: проверка от точки контроля видит строку формата 1 за формата 2", () => {
    append(FIRST);
    const uow = createUnitOfWork(st.port, () => null);
    const first = verifyJournal(uow);
    uow.run((tx) => saveJournalCheckpoints(tx, first.points, 10));
    insertFormat1(2, V2_HASH);
    expect(verifyJournal(uow)).toMatchObject({ ok: false, badOrigins: [{ originNodeId: "n1", firstBadSeq: 2 }] });
  });

  it("формат не убывает: учитывается вся история узла, а не соседняя строка", () => {
    append(FIRST);
    const second = insertFormat1(2, V2_HASH); // порча уже лежит до точки контроля
    const third = insertFormat1(3, second);
    // сосед третьей строки — формата 1; формат 2 есть только через строку от неё
    expect(checkRecord(st.port, "n1", 3, third)).toBe("mismatch");
    expect(scanChain(st.port, "n1", { seq: 2, hash: second })).toEqual({ ok: false, firstBadSeq: 3 });
  });

  it.each([["reason", { reason: "" }], ["command_id", { commandId: "" }], ["causation_id", { causationId: "" }]])(
    "пустая строка и NULL различаются: %s",
    (column, over) => {
      append({ ...FIRST, ...over });
      expect(st.port.get(`SELECT ${column} AS v FROM event`)).toEqual({ v: "" });
      expect(verifyChain(st.port, "n1")).toEqual({ ok: true });
      corrupt(`${column} = NULL`, 1);
      expectBad(1);
    },
  );

  it("одиночный суррогат в originNodeId: проверка журнала по источникам из базы — ok", () => {
    append({ ...FIRST, originNodeId: "n\ud800" });
    expect(verifyJournal(createUnitOfWork(st.port, () => null), { full: true })).toMatchObject({ ok: true, badOrigins: [] });
  });

  it("парные суррогаты не заменяются: подмена знака на два U+FFFD обнаруживается", () => {
    append({ ...FIRST, reason: "é🌍" });
    expect(verifyChain(st.port, "n1")).toEqual({ ok: true });
    corrupt("reason = 'é\uFFFD\uFFFD'", 1);
    expectBad(1);
  });

  // SQLite хранит одиночный суррогат как U+FFFD: хэш обязан считаться от того, что будет прочитано.
  it.each(["id", "action", "reason", "commandId", "correlationId", "causationId", "result"])(
    "честная запись с одиночным суррогатом и NUL в %s проходит проверку",
    (field) => {
      append({ ...FIRST, [field]: "a\ud800b\u0000c" });
      expect(verifyChain(st.port, "n1")).toEqual({ ok: true });
    },
  );
});
