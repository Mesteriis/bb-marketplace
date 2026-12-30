import type { Part } from "./introduction.ts";
export interface FileEdge {
  readonly from: string;
  readonly to: string;
  readonly line: number | null;
}

export const touchesFile = ({ from, to }: FileEdge, paths: ReadonlySet<string>): boolean => paths.has(from) || paths.has(to);
export const MAX_OVERLAY_PATHS = 20_000;

export interface PartLink {
  readonly from: string;
  readonly to: string;
  readonly count: number;
  readonly sample: readonly FileEdge[];
  readonly scope?: "package";
}

export interface Users {
  readonly scope: "file" | "package";
  readonly files: readonly { readonly path: string; readonly depth: number }[];
}

export interface GraphEdge extends FileEdge {
  readonly confidence: string;
  readonly builders: readonly string[];
}

const compare = (a: string, b: string): number => a === b ? 0 : a < b ? -1 : 1;
const edgeOrder = (a: FileEdge, b: FileEdge): number =>
  compare(a.from, b.from) || compare(a.to, b.to) || (a.line ?? Number.MAX_SAFE_INTEGER) - (b.line ?? Number.MAX_SAFE_INTEGER);

const goPackage = (path: string): string => path.slice(0, path.lastIndexOf("/") + 1);
const goTest = (path: string): boolean => path.endsWith("_test.go");
const goWork = (path: string): boolean => path.endsWith(".go") && !goTest(path);

const isGoImport = (edge: FileEdge, includeTests: boolean): boolean =>
  edge.from.endsWith(".go") && edge.to.endsWith(".go") && !(includeTests && goTest(edge.to));

export const dependencyTargetKey = (edge: FileEdge, includeTests = false): string =>
  isGoImport(edge, includeTests) ? `package:${goPackage(edge.to)}` : `file:${edge.to}`;

/** Из импорта пакета следует связь со всеми его частями или блоками. */
export function dependencyTargets(paths: Iterable<string>, owner: (path: string) => string | undefined, includeTests = false) {
  const packageParts = new Map<string, Set<string>>();
  for (const path of paths) {
    const part = owner(path);
    if (part === undefined || !goWork(path)) continue;
    const directory = goPackage(path);
    const members = packageParts.get(directory) ?? new Set<string>();
    members.add(part);
    packageParts.set(directory, members);
  }
  return (edge: FileEdge): { keys: Iterable<string>; scope?: "package" } => {
    if (!isGoImport(edge, includeTests)) {
      const to = owner(edge.to);
      return { keys: to === undefined ? [] : [to] };
    }
    const directory = goPackage(edge.to);
    if (!goWork(edge.to) || (goWork(edge.from) && goPackage(edge.from) === directory)) return { keys: [] };
    return { keys: packageParts.get(directory) ?? [], scope: "package" };
  };
}

export function partLinks(parts: readonly Part[], edges: readonly FileEdge[], includeTests = false): readonly PartLink[] {
  const partOf = new Map(parts.flatMap(part => part.paths.map(path => [path, part.key] as const)));
  const targets = dependencyTargets(partOf.keys(), path => partOf.get(path), includeTests);
  const found = new Map<string, PartLink & { count: number; sample: FileEdge[] }>();
  const imports = new Set<string>();
  for (const edge of [...edges].sort(edgeOrder)) {
    const from = partOf.get(edge.from);
    if (from === undefined) continue;
    const { keys, scope } = targets(edge);
    if (scope === "package") {
      const key = JSON.stringify([edge.from, dependencyTargetKey(edge, includeTests), edge.line]);
      if (imports.has(key)) continue;
      imports.add(key);
    }
    for (const to of keys) {
      if (from === to) continue;
      const key = JSON.stringify([from, to, scope]);
      const link = found.get(key) ?? { from, to, count: 0, sample: [], ...(scope === undefined ? {} : { scope }) };
      link.count++;
      if (link.sample.length < 3) link.sample.push({ from: edge.from, to: edge.to, line: edge.line });
      found.set(key, link);
    }
  }
  return [...found.values()].sort((a, b) => compare(a.from, b.from) || compare(a.to, b.to) || compare(a.scope ?? "", b.scope ?? ""));
}

export interface FileFocus {
  readonly focus: readonly string[];
  readonly direction: "from" | "to" | "both";
  readonly depth: 1 | 2 | 3;
}

function fileWalk(edges: readonly FileEdge[], direction: "from" | "to", packageScope: boolean) {
  const keyOf = (path: string): string => packageScope && goWork(path) ? "package:" + goPackage(path) : "file:" + path;
  const other = direction === "from" ? "to" : "from";
  const adjacent = new Map<string, FileEdge[]>();
  for (const edge of edges) {
    const { from, to } = edge;
    if (goTest(to) || (goWork(to) && goWork(from) && goPackage(to) === goPackage(from))) continue;
    const key = keyOf(edge[direction]);
    const neighbors = adjacent.get(key) ?? [];
    neighbors.push(edge);
    adjacent.set(key, neighbors);
  }
  return { keyOf, other, adjacent } as const;
}

function* walkFileEdges({ keyOf, other, adjacent }: ReturnType<typeof fileWalk>, path: string, depth: FileFocus["depth"]) {
  const start = keyOf(path);
  const seen = new Set([start]);
  let level = [start];
  for (let at = 1; at <= depth && level.length > 0; at++) {
    const next: string[] = [];
    for (const vertex of level) {
      for (const edge of adjacent.get(vertex) ?? []) {
        const neighbor = edge[other];
        const key = keyOf(neighbor);
        if (key === start) continue;
        yield { edge, neighbor, at };
        // Тест сам может использовать пакет, но транзит через тест не имеет смысла.
        if (!goTest(neighbor) && !seen.has(key)) {
          seen.add(key);
          next.push(key);
        }
      }
    }
    level = next;
  }
}

/** Импорт Go указывает на пакет, даже когда индексатор записал путь одного файла. */
export function fileUsers(edges: readonly FileEdge[], path: string, depth: FileFocus["depth"]): Users {
  if (goTest(path)) return { scope: "file", files: [] };
  const packageScope = goWork(path);
  const files = new Map<string, number>();
  for (const { neighbor, at } of walkFileEdges(fileWalk(edges, "to", packageScope), path, depth)) {
    if (!files.has(neighbor)) files.set(neighbor, at);
  }
  return { scope: packageScope ? "package" : "file",
    files: [...files].map(([path, depth]) => ({ path, depth })).sort((a, b) => a.depth - b.depth || compare(a.path, b.path)) };
}

export function focusedFileEdges(edges: readonly FileEdge[], { focus, direction, depth }: FileFocus): readonly FileEdge[] {
  const directions = direction === "both" ? ["from", "to"] as const : [direction];
  const found = new Set<FileEdge>();
  for (const by of directions) {
    for (const packageScope of [false, true]) {
      const starts = new Set(focus.filter(path => goWork(path) === packageScope && (by !== "to" || !goTest(path))));
      if (starts.size === 0) continue;
      const walk = fileWalk(edges, by, packageScope);
      for (const start of starts) {
        for (const { edge } of walkFileEdges(walk, start, depth)) found.add(edge);
      }
    }
  }
  return edges.filter(edge => found.has(edge));
}

export function mergeFileEdges(sources: readonly { readonly builder: string; readonly files: readonly FileEdge[] }[]): readonly GraphEdge[] {
  const pairs = new Map<string, { from: string; to: string; lines: Map<string, number | null> }>();
  for (const { builder, files } of sources) {
    for (const { from, to, line } of files) {
      const key = JSON.stringify([from, to]);
      const pair = pairs.get(key) ?? { from, to, lines: new Map<string, number | null>() };
      const prior = pair.lines.get(builder);
      if (prior == null || (line !== null && line < prior)) pair.lines.set(builder, line);
      pairs.set(key, pair);
    }
  }
  return [...pairs.values()].map(({ from, to, lines }) => {
    const builders = [...lines.keys()].sort(compare);
    const line = builders.map(builder => lines.get(builder)!).find(value => value !== null) ?? null;
    return { from, to, line, confidence: builders.length > 1 ? "confirmed" : builders[0]!, builders };
  }).sort(edgeOrder);
}
