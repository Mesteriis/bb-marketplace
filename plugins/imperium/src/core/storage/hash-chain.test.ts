// P3A-05, проверка (5): SHA-256, каноническая запись, хэш события, проверка цепочки по источнику.
// Ожидаемые значения — литералы: векторы SHA-256 из FIPS 180-4 и вывод `shasum -a 256` по литеральной строке.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { canonicalJson, CanonicalJsonError, computeEventHash, GENESIS_HASH, sha256Hex, verifyChain } from "./hash-chain.ts";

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
    expect(runMigrations({ port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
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
