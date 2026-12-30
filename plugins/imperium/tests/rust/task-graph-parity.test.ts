import { afterAll, beforeAll, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { strictParse } from "../../src/adapters/bb/strict-json.ts";
import type { RustCore } from "../../src/adapters/bb/rust-core.ts";
import { startGraphCore } from "../support/rust-graph.ts";
import { validateDependencyEdge as legacy } from "./legacy/dependencies-legacy.ts";
import { validateDependencyEdge, validateDependencyEdges } from "../../src/core/domain/dependencies.ts";
import { strictEncode } from "../../src/adapters/bb/strict-json.ts";

let core: RustCore | undefined;
afterAll(() => { core?.dispose(); core = undefined; });
beforeAll(async () => {
  core = await startGraphCore();
}, 120_000);

it("C-DOM-1 Q3: проверка базы отделена от проверки нового ребра", () => {
  const graph = { nodes: ["X", "Y", "C", "A"], existing: [0, 1, 0, 1, 0, 0] };
  expect(core!.call("find_cycle", graph)).toEqual({ path: ["X", "Y", "X"] });
  expect(core!.call("validate_dependency_edge", { ...graph, batch: [2, 3, 0] })).toEqual({ already_exists: false });
});

it("C-DOM-1: пакет отсортирован до отказа, дубликат учтён один раз", () => {
  const graph = { nodes: ["A", "B", "C"], existing: [] };
  const call = (batch: number[]) => core!.call("validate_dependency_edges", { ...graph, batch });
  expect(call([0, 1, 0, 1, 2, 0])).toEqual({ edges: [0, false, 0, 1, false, 0] });
  expect(call([0, 1, 0, 0, 1, 0])).toEqual({ edges: [1, false, 1] });
  for (const batch of [[0, 1, 0, 1, 0, 0], [1, 0, 0, 0, 1, 0]]) {
    expect(() => call(batch)).toThrowError(expect.objectContaining({ code: "dependency_cycle", params: { index: 1, path: ["A", "B", "A"] } }));
  }
  expect(() => core!.call("validate_dependency_edges", { nodes: ["X", "Y", "Z"], existing: [0, 1, 0], batch: [1, 2, 0, 2, 0, 0] }))
    .toThrowError(expect.objectContaining({ code: "dependency_cycle", params: { index: 1, path: ["X", "Y", "Z", "X"] } }));
});

it("C-DOM-1 Q7: отказ до обхода и границы индексной формы", () => {
  const call = (nodes: string[], batch: number[]) => core!.call("validate_dependency_edges", { nodes, existing: [], batch });
  expect(() => call([""], [])).toThrowError(expect.objectContaining({ code: "invalid_id" }));
  for (const batch of [[-1, 0, 0], [0, 1, 0], [0, 0]]) {
    expect(() => call(["A"], batch)).toThrowError(expect.objectContaining({ code: "invalid_payload" }));
  }
  expect(() => call([""], [0, 0, 7])).toThrowError(expect.objectContaining({ code: "invalid_id" }));
  expect(() => call(["A"], [0, 0, 7])).toThrowError(expect.objectContaining({ code: "unsupported_value" }));
});

it("ADR-0013 §3: 8 МиБ конверта допустимы, ещё байт — отказ без потери готовности", () => {
  const nodes = Array<string>(33000).fill("a".repeat(251));
  const payload = { nodes, existing: [], batch: [] };
  const used = strictEncode({ abi: 1, schema: 1, op: "validate_dependency_edges", payload }).length;
  const extra = 8388608 - used;
  for (let index = 0; index < extra; index++) nodes[index] += "b";
  expect(core!.call("validate_dependency_edges", payload)).toEqual({ edges: [] });
  nodes[0] += "c";
  expect(() => core!.call("validate_dependency_edges", payload)).toThrowError(expect.objectContaining({ code: "limit_exceeded" }));
  expect(core!.state()).toBe("ready");
}, 60_000);

it("C-DOM-1 Q7: предел итогового графа, включая дубли и новые узлы", () => {
  const nodes = Array.from({ length: 200003 }, (_, index) => String(index));
  const existing: number[] = [];
  for (let index = 0; index < 199998; index++) existing.push(index, index + 1, 0);
  const batch = (...values: number[]) => core!.call("validate_dependency_edges", { nodes, existing, batch: values });
  const single = (...values: number[]) => core!.call("validate_dependency_edge", { nodes, existing, batch: values });
  const limit = expect.objectContaining({ code: "limit_exceeded", params: { direction: "input" } });
  expect(batch(0, 2, 0, 0, 3, 0)).toEqual({ edges: [0, false, 0, 1, false, 0] });
  expect(() => batch(0, 2, 0, 0, 3, 0, 0, 4, 0)).toThrowError(limit);
  existing.push(199998, 199999, 0);
  expect(single(0, 2, 0)).toEqual({ already_exists: false });
  expect(single(199999, 200000, 0)).toEqual({ already_exists: false });
  expect(() => single(200000, 200001, 0)).toThrowError(limit);
  expect(batch(0, 2, 0, 0, 2, 0)).toEqual({ edges: [1, false, 1] });
  existing.push(199999, 200000, 0);
  expect(() => single(0, 2, 0)).toThrowError(limit);
  expect(() => batch(0, 2, 0)).toThrowError(limit);
  expect(() => single(0, 200001, 0)).toThrowError(limit);
  expect(single(0, 1, 0)).toEqual({ already_exists: true });
  expect(batch(0, 1, 0)).toEqual({ edges: [0, true, 0] });
  const repeats = Array<number[]>(200001).fill([0, 1, 0]).flat();
  expect(core!.call("validate_dependency_edges", { nodes: ["A", "B"], existing: [], batch: repeats })).toEqual({ edges: [200000, false, 200000] });
}, 120_000);

const edge = (task: string, dependsOn: string) => ({ task, dependsOn });
const ab = edge("A", "B");
const bc = edge("B", "C");
const ac = edge("A", "C");
const bd = edge("B", "D");
const cd = edge("C", "D");

type Triple = [string, string, string?];
const fixtures = strictParse(readFileSync(new URL("../../rust/fixtures/dependency-cases.json", import.meta.url))) as {
  cases: { name: string; existing: Triple[]; edge: Triple; expect: { decision: string; already_exists?: boolean; code?: string; path?: string[] } }[];
};
const fromTriple = ([task, dependsOn, kind]: Triple) => ({ task, dependsOn, kind });
it.each(fixtures.cases)("C-DOM-1 через ABI: $name", item => {
  const result = validateDependencyEdge(core!, item.existing.map(fromTriple), fromTriple(item.edge));
  const { decision, ...expected } = item.expect;
  if (decision === "allowed") expect(result).toMatchObject({ ok: true, value: expected });
  else expect(result).toMatchObject({ ok: false, error: expected });
});

it("ADR-0013: 1 000 000 токенов допустимы, 1 000 001 → invalid_request", () => {
  const full = Array(333327).fill(ab);
  full.push({ task: "A", dependsOn: "A", kind: "discovered_from" });
  expect(validateDependencyEdges(core!, [], Array(333328).fill({ task: "A", dependsOn: "A", kind: "discovered_from" })))
    .toMatchObject({ ok: true, value: { already_exists: 0, pending: [{ task: "A", dependsOn: "A", kind: "discovered_from" }] } });
  expect(validateDependencyEdges(core!, [], full)).toMatchObject({ ok: false, error: { code: "invalid_request" } });
  expect(core!.state()).toBe("ready");
}, 30000);

it.each([
  { existing: [ab, bc], next: edge("C", "A"), path: ["A", "B", "C", "A"] },
  { existing: [ab, ac, bd, cd], next: edge("D", "A"), path: ["A", "B", "D", "A"] },
  { existing: [], next: edge("A", "A"), path: ["A", "A"] },
])("C-DOM-1 Q1–Q2: путь $path", ({ existing, next, path }) => {
  const refusal = { ok: false, error: { code: "dependency_cycle", path } };
  expect(legacy(existing, next)).toMatchObject(refusal);
  expect(validateDependencyEdge(core!, existing, next)).toMatchObject(refusal);
});

it("C-DOM-1 Q4: прежний обход зависел от порядка входа", () => {
  const existing = [ac, cd, bd, ab];
  const next = edge("D", "A");
  expect(legacy(existing, next)).toMatchObject({ error: { path: ["A", "C", "D", "A"] } });
  expect(validateDependencyEdge(core!, existing, next)).toMatchObject({ error: { path: ["A", "B", "D", "A"] } });
});

it("C-DOM-1 Q5–Q8: дубли, виды и непрозрачные идентификаторы", () => {
  expect(legacy([ab], ab).ok).toBe(true);
  expect(validateDependencyEdge(core!, [ab], ab)).toMatchObject({ ok: true, value: { already_exists: true } });
  expect(validateDependencyEdge(core!, [ab], { ...ab, kind: "discovered_from" })).toMatchObject({ value: { already_exists: false } });
  expect(validateDependencyEdge(core!, [ab], { ...edge("B", "A"), kind: "discovered_from" }).ok).toBe(true);
  expect(validateDependencyEdge(core!, [], { ...ab, kind: "x" })).toMatchObject({ error: { code: "unsupported_value" } });
  for (const id of ["", "a".repeat(257), "é".repeat(129)]) {
    expect(validateDependencyEdge(core!, [], edge(id, "A"))).toMatchObject({ error: { code: "invalid_id" } });
  }
  expect(validateDependencyEdge(core!, [], edge("é", "e\u0301")).ok).toBe(true);
  expect(validateDependencyEdge(core!, [], edge("9007199254740993", "é".repeat(128))).ok).toBe(true);
});
