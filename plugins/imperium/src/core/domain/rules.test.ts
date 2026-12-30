import { beforeAll, describe, expect, it } from "vitest";
import { startGraphCore } from "../../../tests/support/rust-graph.ts";
import type { DependencyEdge } from "./dependencies.ts";
import type { Result } from "./index.ts";

const unwrap = (r: Result<string>): string => {
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
};
const encodeUlid = (ms: number, rnd: Uint8Array): string => unwrap(encodeUlidResult(ms, rnd));
const encodeUuidV7 = (ms: number, rnd: Uint8Array): string => unwrap(encodeUuidV7Result(ms, rnd));
import {
  canAccept,
  canReassignSideEffecting,
  checkSingleOwner,
  compareFence,
  encodeUlid as encodeUlidResult,
  encodeUuidV7 as encodeUuidV7Result,
  isUlid,
  isUuidV7,
  makeBBRef,
  bbRefEquals,
  validateDependencyEdge as validateWithCore,
} from "./index.ts";

let core: Awaited<ReturnType<typeof startGraphCore>>;
beforeAll(async () => { core = await startGraphCore(); }, 120_000);
const validateDependencyEdge = (existing: readonly DependencyEdge[], edge: DependencyEdge) => validateWithCore(core, existing, edge);

describe("зависимости", () => {
  const edges = [
    { task: "A", dependsOn: "B" },
    { task: "B", dependsOn: "C" },
  ];
  it("цикл A→B→C→A отклонён с путём", () => {
    const r = validateDependencyEdge(edges, { task: "C", dependsOn: "A" });
    expect(r).toMatchObject({ ok: false, error: { code: "dependency_cycle", path: ["A", "B", "C", "A"] } });
  });
  it("ребро A→A — цикл", () => {
    const r = validateDependencyEdge([], { task: "A", dependsOn: "A" });
    expect(r).toMatchObject({ ok: false, error: { code: "dependency_cycle", path: ["A", "A"] } });
  });
  it("ацикличное ребро принято", () => {
    expect(validateDependencyEdge(edges, { task: "A", dependsOn: "C" }).ok).toBe(true);
    expect(validateDependencyEdge(edges, { task: "D", dependsOn: "A" }).ok).toBe(true);
  });
});

describe("приёмка", () => {
  it("автор не принимает свою работу", () => {
    expect(canAccept({ id: "u1", role: "Инквизиция" }, { id: "u1", role: "Инквизиция" })).toMatchObject({
      ok: false,
      error: { code: "self_acceptance_denied" },
    });
  });
  it("другой субъект принимает", () => {
    expect(canAccept({ id: "u1", role: "Аналитик" }, { id: "u2", role: "Аналитик" }).ok).toBe(true);
  });
  it("сравнение по identity, не по роли", () => {
    expect(canAccept({ id: "u1", role: "Инквизиция" }, { id: "u1", role: "Аналитик" })).toMatchObject({
      ok: false,
      error: { code: "self_acceptance_denied" },
    });
  });
});

describe("единственный владелец", () => {
  it.each(["offered", "accepted", "active"])("живое назначение %s → task_has_owner", (state) => {
    expect(checkSingleOwner([{ state }])).toMatchObject({ ok: false, error: { code: "task_has_owner" } });
  });
  it.each(["completed", "withdrawn", "superseded"])("завершённое %s не мешает", (state) => {
    expect(checkSingleOwner([{ state }]).ok).toBe(true);
  });
  it("пусто — можно", () => {
    expect(checkSingleOwner([]).ok).toBe(true);
  });
});

describe("BBRef", () => {
  it("без nodeId — ошибка", () => {
    expect(makeBBRef({ nodeId: "", localId: "t1" })).toMatchObject({ ok: false, error: { code: "invalid_bbref" } });
    expect(makeBBRef({ localId: "t1" } as never)).toMatchObject({ ok: false, error: { code: "invalid_bbref" } });
    expect(makeBBRef({ nodeId: "n1", localId: "" }).ok).toBe(false);
  });
  it("тот же nodeId и другой localId — не равны", () => {
    const a = makeBBRef({ nodeId: "n1", localId: "t1" });
    const b = makeBBRef({ nodeId: "n1", localId: "t2" });
    if (!a.ok || !b.ok) throw new Error("ожидались корректные ссылки");
    expect(bbRefEquals(a.value, b.value)).toBe(false);
  });
  it("равенство требует и nodeId, и localId", () => {
    const a = makeBBRef({ nodeId: "n1", localId: "t1" });
    const b = makeBBRef({ nodeId: "n2", localId: "t1" });
    const c = makeBBRef({ nodeId: "n1", localId: "t1" });
    if (!a.ok || !b.ok || !c.ok) throw new Error("ожидались корректные ссылки");
    expect(bbRefEquals(a.value, b.value)).toBe(false);
    expect(bbRefEquals(a.value, c.value)).toBe(true);
  });
});

describe("идентификаторы", () => {
  const rand = new Uint8Array(10).fill(0xab);
  it("ULID: 26 символов Crockford", () => {
    const id = encodeUlid(1_700_000_000_000, rand);
    expect(id).toHaveLength(26);
    expect(id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(isUlid(id)).toBe(true);
    expect(isUlid("I".repeat(26))).toBe(false);
    expect(isUlid("0".repeat(25))).toBe(false);
  });
  it("ULID: разница 1 мс упорядочена", () => {
    const a = encodeUlid(1_700_000_000_000, rand);
    const b = encodeUlid(1_700_000_000_001, rand);
    expect(a < b).toBe(true);
  });
  it("ULID: известное значение времени 0 и 1", () => {
    expect(encodeUlid(0, new Uint8Array(10))).toBe("0".repeat(26));
    expect(encodeUlid(1, new Uint8Array(10))).toBe("0000000001" + "0".repeat(16));
  });
  it("UUIDv7: тринадцатая hex-цифра 7, вариант 8–b", () => {
    const id = encodeUuidV7(1_700_000_000_000, rand);
    expect(id.replaceAll("-", "")[12]).toBe("7");
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(isUuidV7(id)).toBe(true);
    expect(isUuidV7("00000000-0000-4000-8000-000000000000")).toBe(false);
  });
  it("UUIDv7: порядок по времени и известный префикс", () => {
    expect(encodeUuidV7(0x018f_0000_0001, rand).startsWith("018f0000-0001-7")).toBe(true);
    expect(encodeUuidV7(1, rand) < encodeUuidV7(2, rand)).toBe(true);
  });
});

describe("fence", () => {
  it("сравнение числами, не строками", () => {
    expect(compareFence({ epoch: 10, attempt: 1 }, { epoch: 9, attempt: 1 })).toBe(1);
    expect(compareFence({ epoch: 9, attempt: 1 }, { epoch: 10, attempt: 1 })).toBe(-1);
    expect(compareFence({ epoch: 3, attempt: 10 }, { epoch: 3, attempt: 9 })).toBe(1);
    expect(compareFence({ epoch: 3, attempt: 2 }, { epoch: 3, attempt: 2 })).toBe(0);
  });
});

describe("переназначение пишущей задачи (ADR-0003 §6)", () => {
  const base = { sideEffecting: true, oldAttemptProvenStopped: false, isolatedWriteScope: false, ownerAcceptedRisk: false };
  it("только по timeout запрещено", () => {
    expect(canReassignSideEffecting(base)).toMatchObject({ ok: false, error: { code: "reassign_denied" } });
  });
  it.each(["oldAttemptProvenStopped", "isolatedWriteScope", "ownerAcceptedRisk"])("%s разрешает", (k) => {
    expect(canReassignSideEffecting({ ...base, [k]: true }).ok).toBe(true);
  });
  it("не пишущая задача — без условий", () => {
    expect(canReassignSideEffecting({ ...base, sideEffecting: false }).ok).toBe(true);
  });
});

describe("зависимости: длинные цепочки и свойства", () => {
  it("цепочка из 50000 рёбер + замыкающее ребро — Result, не исключение", () => {
    const n = 50_000;
    const edges = Array.from({ length: n }, (_, i) => ({ task: `t${i}`, dependsOn: `t${i + 1}` }));
    const r = validateDependencyEdge(edges, { task: `t${n}`, dependsOn: "t0" });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("dependency_cycle");
      expect(r.error.path?.length).toBe(n + 2);
      expect(r.error.path?.[0]).toBe("t0");
      expect(r.error.path?.[n + 1]).toBe("t0");
    }
  });
  it("длинная цепочка без замыкания принимается", () => {
    const edges = Array.from({ length: 50_000 }, (_, i) => ({ task: `t${i}`, dependsOn: `t${i + 1}` }));
    expect(validateDependencyEdge(edges, { task: "x", dependsOn: "t0" }).ok).toBe(true);
  });
  it("граф с уже существующим циклом завершается", () => {
    const edges = [{ task: "A", dependsOn: "B" }, { task: "B", dependsOn: "A" }];
    expect(validateDependencyEdge(edges, { task: "C", dependsOn: "A" }).ok).toBe(true);
  });
  it("путь цикла идёт по существующим рёбрам; ромб не ложный цикл", () => {
    const e = [{ task: "A", dependsOn: "B" }, { task: "A", dependsOn: "C" }, { task: "B", dependsOn: "D" }, { task: "C", dependsOn: "D" }];
    expect(validateDependencyEdge(e, { task: "E", dependsOn: "A" }).ok).toBe(true);
    expect(validateDependencyEdge(e, { task: "D", dependsOn: "A" })).toMatchObject({ ok: false, error: { path: ["A", "B", "D", "A"] } });
  });
});

describe("идентификаторы: границы и алфавит", () => {
  const z = new Uint8Array(10);
  it("весь алфавит Crockford в кодировщике", () => {
    const rnd = Uint8Array.from([0x84, 0x65, 0x3a, 0x56, 0xd7, 0xc6, 0x75, 0xbe, 0x77, 0xdf]);
    expect(encodeUlid(0, rnd)).toBe("0000000000GHJKMNPQRSTVWXYZ");
    expect(encodeUlid(2 ** 48 - 1, new Uint8Array(10).fill(255))).toBe("7ZZZZZZZZZZZZZZZZZZZZZZZZZ");
    expect(encodeUlid(1_469_918_176_385, Uint8Array.from([0xd4, 0x1c, 0x4a, 0x66, 0x6b, 0xb5, 0x1c, 0x29, 0x31, 0x12])).slice(0, 10)).toBe("01ARYZ6S41");
  });
  it("isUlid: первый символ ≤ 7, алфавит без I L O U", () => {
    expect(isUlid("7" + "Z".repeat(25))).toBe(true);
    expect(isUlid("8" + "0".repeat(25))).toBe(false);
    expect(isUlid("0".repeat(25) + "I")).toBe(false);
    expect(isUlid("0".repeat(25) + "L")).toBe(false);
    expect(isUlid("0".repeat(25) + "O")).toBe(false);
    expect(isUlid("0".repeat(25) + "U")).toBe(false);
    expect(isUlid("0".repeat(25) + "a")).toBe(false);
    expect(isUlid("0".repeat(27))).toBe(false);
  });
  it.each([-1, 2 ** 48, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("время %s → invalid_id, без исключения", (ms) => {
    expect(encodeUlidResult(ms, z)).toMatchObject({ ok: false, error: { code: "invalid_id" } });
    expect(encodeUuidV7Result(ms, z)).toMatchObject({ ok: false, error: { code: "invalid_id" } });
  });
  it("границы времени принимаются", () => {
    expect(encodeUlidResult(0, z).ok).toBe(true);
    expect(encodeUlidResult(2 ** 48 - 1, z).ok).toBe(true);
    expect(encodeUuidV7Result(0, z).ok).toBe(true);
    expect(encodeUuidV7Result(2 ** 48 - 1, z).ok).toBe(true);
  });
  it("меньше 10 случайных байт → invalid_id; ровно 10 и больше — ok", () => {
    expect(encodeUlidResult(1, new Uint8Array(9))).toMatchObject({ ok: false, error: { code: "invalid_id" } });
    expect(encodeUuidV7Result(1, new Uint8Array(9))).toMatchObject({ ok: false, error: { code: "invalid_id" } });
    expect(encodeUlidResult(1, new Uint8Array(10)).ok).toBe(true);
    expect(encodeUuidV7Result(1, new Uint8Array(11)).ok).toBe(true);
  });
  it("UUIDv7: нулевые и полные байты дают версию 7 и вариант 8/b", () => {
    expect(encodeUuidV7(0, z)).toBe("00000000-0000-7000-8000-000000000000");
    expect(encodeUuidV7(2 ** 48 - 1, new Uint8Array(10).fill(255))).toBe("ffffffff-ffff-7fff-bfff-ffffffffffff");
  });
});
