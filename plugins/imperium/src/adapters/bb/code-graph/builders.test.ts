import { readFile, mkdir, writeFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { astOutput } from "./ast-bro.ts";
import { rebuildGraphicle, graphicleOutput, graphQuery } from "./graphicle.ts";

const fixture = (name: string) => readFile(new URL(`../../../../tests/fixtures/code-graph/${name}`, import.meta.url), "utf8");

it("разбирает только известную схему ast-bro и разрешённые пути", async () => {
  const valid = await fixture("ast.json");
  expect(astOutput(valid)).toMatchObject({
    files: [{ from: "two.ts", to: "one.ts", line: 1 }], counts: { files: 2, symbols: 0, edges: 1 },
  });
  expect(() => astOutput(valid.replace("graph.v1", "graph.v7"))).toThrow();
  expect(() => astOutput(valid.replace('"one.ts"', '"../one.ts"'))).toThrow();
});

it("даёт импорт и вызов из graphicle, ищет имена буквально", async () => {
  const graph = graphicleOutput(await fixture("graphicle.json"));
  expect(graph.files).toEqual([{ from: "two.ts", to: "one.ts", line: 1 }]);
  expect(graph.counts).toEqual({ files: 2, symbols: 2, edges: 2, discardedEdges: 0 });
  expect(graphQuery(graph, { kind: "callers", symbol: "first" })).toEqual({
    nodes: [{ id: "two_second", name: "second()", file: "two.ts", line: 2 }], hidden: 0,
  });
  expect(graphQuery(graph, { kind: "calls", symbol: "--help" })).toEqual({ nodes: [], hidden: 0 });
  expect(graphQuery(graph, { kind: "path", from: "second", to: "first" })).toEqual({
    nodes: [{ id: "two_second", name: "second()", file: "two.ts", line: 2 },
      { id: "one_first", name: "first()", file: "one.ts", line: 1 }], hidden: 0,
  });
});

it("принимает links после update graphicle", async () => {
  const valid = await fixture("graphicle.json");
  const updated = valid.replace('"edges":', '"links":').replace(/^{/, '{"directed":false,');
  expect(graphicleOutput(updated).counts).toEqual({ files: 2, symbols: 2, edges: 2, discardedEdges: 0 });
  expect(graphicleOutput(updated).files).toEqual([{ from: "two.ts", to: "one.ts", line: 1 }]);
});

it("находит вызывающих метод Graphicle с ведущей точкой по имени и пакету", async () => {
  const graph = graphicleOutput((await fixture("graphicle.json")).replace('"first()"', '".ByMAC()"').replace('"one.ts","source_location":"L1","_callable"', '"devices/store.go","source_location":"L1","_callable"'));
  const expected = { nodes: [{ id: "two_second", name: "second()", file: "two.ts", line: 2 }], hidden: 0 };
  expect(graphQuery(graph, { kind: "callers", symbol: "ByMAC" })).toEqual(expected);
  expect(graphQuery(graph, { kind: "callers", symbol: "devices.ByMAC" })).toEqual(expected);
});

it("плохой отчёт графа оставляет прошлый граф, следующий запуск перестраивает в той же папке", async () => {
  const project = await mkdtemp(join(tmpdir(), "imperium-graph-rebuild-"));
  const tree = join(project, "tree"), db = join(tree, ".graphicle"), path = join(db, "graph.json");
  const valid = await fixture("graphicle.json");
  await mkdir(db, { recursive: true });
  await writeFile(path, valid);
  const launch = vi.fn().mockImplementationOnce(async () => { await writeFile(path, '{"foreign":1}'); return { code: 0 }; })
    .mockImplementationOnce(async () => { await writeFile(path, '{"foreign":1}'); return { code: 0 }; })
    .mockImplementationOnce(async () => { await writeFile(path, valid); return { code: 0 }; });
  try {
    await expect(rebuildGraphicle(project, tree, launch)).rejects.toThrow();
    expect(await readFile(path, "utf8")).toBe(valid);
    expect((await rebuildGraphicle(project, tree, launch)).counts).toEqual({ files: 2, symbols: 2, edges: 2, discardedEdges: 0 });
    expect(launch.mock.calls.map(([args]) => args)).toEqual([
      ["update", ".", "--no-cluster"], ["extract", ".", "--code-only", "--no-cluster"], ["extract", ".", "--code-only", "--no-cluster"],
    ]);
  } finally { await rm(project, { recursive: true, force: true }); }
});

it("считает висячие рёбра, разрешает ровно процент и отклоняет больше", async () => {
  const source = JSON.parse(await fixture("graphicle.json"));
  const broken = { source: "two", target: "missing", relation: "imports_from" };
  const atLimit = { ...source, edges: [...Array.from({ length: 99 }, () => source.edges[0]), broken] };
  expect(graphicleOutput(JSON.stringify(atLimit)).counts).toMatchObject({ discardedEdges: 1 });
  expect(() => graphicleOutput(JSON.stringify({ ...source, edges: [...source.edges, broken] })))
    .toThrow("Граф содержит 1 из 3 рёбер без узла");
});

it("сбой обновления поднимает граф с нуля один раз в том же вызове", async () => {
  const project = await mkdtemp(join(tmpdir(), "imperium-graph-review-rebuild-"));
  const tree = join(project, "tree"), db = join(tree, ".graphicle"), path = join(db, "graph.json");
  const valid = await fixture("graphicle.json");
  await mkdir(db, { recursive: true });
  await writeFile(path, valid);
  await writeFile(join(db, "corrupt-cache"), "повреждение");
  const launch = vi.fn().mockResolvedValueOnce({ code: 3 }).mockImplementationOnce(async () => {
    await expect(readFile(join(db, "corrupt-cache"))).rejects.toMatchObject({ code: "ENOENT" });
    await writeFile(path, valid);
    return { code: 0 };
  });
  try {
    expect((await rebuildGraphicle(project, tree, launch)).counts).toMatchObject({ files: 2, symbols: 2, edges: 2 });
    expect(launch.mock.calls.map(([args]) => args)).toEqual([
      ["update", ".", "--no-cluster"], ["extract", ".", "--code-only", "--no-cluster"],
    ]);
  } finally { await rm(project, { recursive: true, force: true }); }
});

it("порог висячих рёбер отклоняет обновление и сохраняет старый граф", async () => {
  const project = await mkdtemp(join(tmpdir(), "imperium-graph-review-edges-"));
  const tree = join(project, "tree"), db = join(tree, ".graphicle"), path = join(db, "graph.json");
  const valid = await fixture("graphicle.json");
  const broken = '{"nodes":[],"edges":[{"source":"gone","target":"missing","relation":"calls"}]}';
  await mkdir(db, { recursive: true });
  await writeFile(path, valid);
  const launch = vi.fn(async () => { await writeFile(path, broken); return { code: 0 }; });
  try {
    await expect(rebuildGraphicle(project, tree, launch)).rejects.toMatchObject({ code: "bad_output", message: "Граф содержит 1 из 1 рёбер без узла" });
    expect(launch).toHaveBeenCalledTimes(1);
    expect(await readFile(path, "utf8")).toBe(valid);
  } finally { await rm(project, { recursive: true, force: true }); }
});
