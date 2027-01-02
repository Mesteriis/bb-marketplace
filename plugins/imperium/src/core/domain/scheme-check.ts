import { dependencyTargetKey, dependencyTargets, type FileEdge } from "./code-graph.ts";
import type { MapPart } from "./introduction-map.ts";
import { isSchemeTestEdge, isSchemeTestFile, type Scheme } from "./project-scheme.ts";

export const SCHEME_ADVICE_STEP = -1;

type BlockOf = (path: string) => string | undefined;
type BlockPair = Pick<BlockUse, "from" | "to">;
export interface BlockUse {
  readonly from: string;
  readonly to: string;
  readonly file: string;
  readonly line: number | null;
}
export type SchemeViolation = BlockUse & { readonly reason: "unknown" | "forbidden" };
export interface SchemeUnchecked {
  readonly count: number;
  readonly paths: readonly string[];
}
export const schemeUncheckedLine = ({ count, paths }: SchemeUnchecked): string => `Не проверены файлы (${count}): ${paths.join(", ")}`;
export const isSchemeSource = (path: string): boolean => /\.(?:go|ts|tsx|js|jsx|mjs|cjs)$/i.test(path);

function usesOf(blockOf: BlockOf, paths: Iterable<string>) {
  const targets = dependencyTargets(paths, blockOf);
  return (edge: FileEdge): BlockUse[] => {
    if (isSchemeTestEdge(edge)) return [];
    const from = blockOf(edge.from);
    if (from === undefined) return [];
    return Array.from(targets(edge).keys).flatMap(to => from === to ? [] : [{ from, to, file: edge.from, line: edge.line }]);
  };
}

type Uses = ReturnType<typeof usesOf>;
const filePair = (edge: FileEdge) => JSON.stringify([edge.from, dependencyTargetKey(edge)]);
const key = (edge: FileEdge, use: BlockUse) => JSON.stringify([filePair(edge), use.from, use.to]);
const edgePaths = (edges: readonly FileEdge[]) => edges.flatMap(({ from, to }) => [from, to]);

export function newLinks(before: readonly FileEdge[], after: readonly FileEdge[],
  partOf: BlockOf | { readonly before: BlockOf; readonly after: BlockOf }): readonly BlockUse[] {
  const resolve = typeof partOf === "function" ? { before: partOf, after: partOf } : partOf;
  return addedLinks(before, after, usesOf(resolve.before, edgePaths(before)), usesOf(resolve.after, edgePaths(after)));
}

function addedLinks(before: readonly FileEdge[], after: readonly FileEdge[], initial: Uses, current: Uses): readonly BlockUse[] {
  const known = new Set<string>();
  for (const edge of before) for (const use of initial(edge)) known.add(key(edge, use));
  const uses: BlockUse[] = [];
  for (const edge of after) {
    for (const use of current(edge)) {
      const identity = key(edge, use);
      if (known.has(identity)) continue;
      uses.push(use);
      known.add(identity);
    }
  }
  return uses;
}

const direction = ({ from, to }: BlockPair) => JSON.stringify([from, to]);

export function checkScheme(scheme: Scheme, uses: readonly BlockUse[], before: readonly BlockPair[] = []): readonly SchemeViolation[] {
  const state = new Map(scheme.rules.map(rule => [direction(rule), rule.state]));
  const existing = new Set(before.map(direction));
  return uses.flatMap((use): SchemeViolation[] => {
    const pair = direction(use);
    const rule = state.get(pair);
    if (rule === "forbidden") return [{ ...use, reason: "forbidden" as const }];
    return rule === "allowed" || existing.has(pair) ? [] : [{ ...use, reason: "unknown" as const }];
  });
}

const parentOf = (path: string): string => path.substring(0, path.lastIndexOf("/"));

/** Папка однозначна, только если все файлы карты в её поддереве принадлежат одной части. */
function partOf(parts: readonly MapPart[]): BlockOf {
  const files = new Map<string, string>();
  const folders = new Map<string, string | null>();
  for (const part of parts) {
    for (const path of part.paths) {
      files.set(path, part.key);
      for (let folder = parentOf(path); folder; folder = parentOf(folder)) {
        const previous = folders.get(folder);
        folders.set(folder, previous === undefined || previous === part.key ? part.key : null);
      }
    }
  }
  return path => files.get(path) ?? nearestPart(folders, path);
}

function nearestPart(folders: ReadonlyMap<string, string | null>, path: string): string | undefined {
  for (let folder = parentOf(path); folder; folder = parentOf(folder)) {
    const part = folders.get(folder);
    if (part !== undefined) return part ?? undefined;
  }
  return undefined;
}

function blockOf(part: BlockOf, scheme: Scheme): BlockOf {
  const blocks = new Map(scheme.blocks.flatMap(block => block.parts.map(part => [part, block.key] as const)));
  return path => blocks.get(part(path) ?? "");
}

function uncheckedFiles(added: readonly string[], block: BlockOf): SchemeUnchecked | undefined {
  const paths = [...new Set(added)].filter(path => isSchemeSource(path) && !isSchemeTestFile(path) && block(path) === undefined);
  return paths.length ? { count: paths.length, paths: paths.sort().slice(0, 5) } : undefined;
}

export function compareScheme(base: Scheme, scheme: Scheme, parts: readonly MapPart[], before: readonly FileEdge[], after: readonly FileEdge[],
  inherited: readonly FileEdge[] = [], added: readonly string[] = []) {
  const part = partOf(parts);
  const listed = parts.flatMap(part => part.paths);
  const block = blockOf(part, scheme);
  const initial = usesOf(blockOf(part, base), new Set([...listed, ...edgePaths(before)]));
  const current = usesOf(block, new Set([...listed, ...added, ...edgePaths(after)]));
  const original = new Set(before.map(filePair));
  const neighbors = new Set(inherited.map(filePair).filter(pair => !original.has(pair)));
  const own = after.filter(edge => !neighbors.has(filePair(edge)));
  const findings = checkScheme(scheme, addedLinks(before, own, initial, current), before.flatMap(initial));
  const unchecked = uncheckedFiles(added, block);
  return { findings, ...(unchecked === undefined ? {} : { unchecked }) };
}
